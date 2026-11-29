import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getGatewayTransactionDetail, isGatewayConfigured, GATEWAY_PROVIDER } from '@/lib/midtrans';
import { fulfillPpobOrder } from '@/lib/ppob/fulfill';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && request.headers.get('authorization') === `Bearer ${secret}`);
}

function errorCode(error: unknown) {
  const value = error as { code?: unknown; name?: unknown } | null;
  return String(value?.code || value?.name || 'UNKNOWN');
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 });
  const admin = createAdminClient();
  const checked: Array<{ type: string; id: string; state?: string }> = [];
  const errors: Array<{ type: string; id: string; message: string }> = [];
  const activeStatuses = ['PENDING', 'VERIFYING'];
  const recoverableTopupStatuses = ['EXPIRED', 'CANCELLED', 'REJECTED'];
  const payableTopupStatuses = [...activeStatuses, ...recoverableTopupStatuses];

  const { data: topups } = await admin.from('topups')
    .select('id,status,amount,payment_amount,provider,provider_order_id,provider_txn_id,payment_method,expires_at,paid_at,created_at')
    .eq('provider', GATEWAY_PROVIDER)
    .not('provider_order_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(150);

  for (const topup of topups || []) {
    try {
      const lookupId = topup.provider_txn_id || topup.provider_order_id;
      const provider = isGatewayConfigured() && lookupId && !topup.paid_at && payableTopupStatuses.includes(topup.status)
        ? await getGatewayTransactionDetail(lookupId)
        : null;
      let internalStatus = topup.status;

      if (provider) {
        const internalAmount = Number(topup.payment_amount || topup.amount);
        const providerAmount = Number(provider.amount);
        const fraudStatus = String(provider.fraud_status || '').toLowerCase();
        const matches = Boolean(provider.txn_id) && provider.order_id === topup.provider_order_id && providerAmount === internalAmount;
        let state = 'REVIEW';
        let discrepancy: string | null = null;

        if (!matches) {
          state = 'MISMATCH';
          discrepancy = 'Order ID, transaction ID, atau nominal Midtrans berbeda dengan data internal.';
        } else if (fraudStatus === 'deny' || fraudStatus === 'challenge') {
          state = 'MISMATCH';
          discrepancy = 'Pembayaran memerlukan pemeriksaan fraud Midtrans.';
        } else {
          if (provider.txn_id && provider.txn_id !== topup.provider_txn_id) {
            const { error: saveError } = await admin.from('topups').update({ provider_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
              .eq('id', topup.id).in('status', payableTopupStatuses).is('paid_at', null);
            if (saveError) throw saveError;
          }

          if (provider.status === 'completed') {
            if (recoverableTopupStatuses.includes(topup.status) && !topup.paid_at) {
              const { error: recoverError } = await admin.from('topups').update({ status: 'PENDING', updated_at: new Date().toISOString() })
                .eq('id', topup.id).in('status', recoverableTopupStatuses).is('paid_at', null);
              if (recoverError) throw recoverError;
            }
            const { data: current, error: currentError } = await admin.from('topups').select('status,paid_at').eq('id', topup.id).maybeSingle();
            if (currentError) throw currentError;
            if (current?.status === 'APPROVED') {
              internalStatus = 'APPROVED';
            } else if (current && activeStatuses.includes(current.status) && !current.paid_at) {
              const { error: confirmError } = await admin.rpc('confirm_gateway_topup', {
                p_topup_id: topup.id,
                p_payment_method: topup.payment_method || 'qris',
                p_completed_at: provider.completed_at || new Date().toISOString(),
              });
              if (confirmError) throw confirmError;
              internalStatus = 'APPROVED';
            } else {
              throw Object.assign(new Error('TOPUP_NOT_RECOVERED'), { code: 'TOPUP_NOT_RECOVERED' });
            }
          } else if (['expired', 'canceled', 'failed'].includes(provider.status) && activeStatuses.includes(topup.status)) {
            const status = provider.status === 'expired' ? 'EXPIRED' : provider.status === 'failed' ? 'REJECTED' : 'CANCELLED';
            const { error: terminalError } = await admin.from('topups').update({ status, updated_at: new Date().toISOString() })
              .eq('id', topup.id).in('status', activeStatuses);
            if (terminalError) throw terminalError;
            internalStatus = status;
          } else if (provider.status === 'pending' && activeStatuses.includes(topup.status) && topup.expires_at &&
              new Date(topup.expires_at).getTime() <= Date.now()) {
            const { error: expiryError } = await admin.from('topups').update({ status: 'EXPIRED', updated_at: new Date().toISOString() })
              .eq('id', topup.id).in('status', activeStatuses);
            if (expiryError) throw expiryError;
            internalStatus = 'EXPIRED';
          }
        }

        const { data: internal } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'TOPUP', p_source_id: topup.id });
        state = matches && fraudStatus !== 'deny' && fraudStatus !== 'challenge' ? internal?.state || 'REVIEW' : state;
        discrepancy = matches && fraudStatus !== 'deny' && fraudStatus !== 'challenge' ? internal?.discrepancy || null : discrepancy;
        await admin.from('payment_reconciliation').upsert({
          source_type: 'TOPUP', source_id: topup.id, provider: GATEWAY_PROVIDER,
          internal_status: internalStatus, provider_status: provider.status,
          internal_amount: internalAmount, provider_amount: providerAmount,
          wallet_amount: internal?.wallet_amount ?? null, state, discrepancy,
          checked_at: new Date().toISOString(), metadata: { runner: 'v112-cron', payment_method: topup.payment_method },
        }, { onConflict: 'source_type,source_id' });
        checked.push({ type: 'TOPUP', id: topup.id, state });
      } else {
        const { data: internal } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'TOPUP', p_source_id: topup.id });
        checked.push({ type: 'TOPUP', id: topup.id, state: internal?.state });
      }
    } catch (error: unknown) {
      errors.push({ type: 'TOPUP', id: topup.id, message: errorCode(error) });
    }
  }

  const { data: orders } = await admin.from('orders')
    .select('id,order_number,status,total_amount,payment_method,gateway_method,gateway_reference,gateway_txn_id,paid_at,created_at')
    .order('created_at', { ascending: false })
    .limit(150);

  for (const order of orders || []) {
    try {
      const { data: internal } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'ORDER', p_source_id: order.id });
      let state = internal?.state;
      let internalStatus = order.status;
      const lookupId = order.gateway_txn_id || order.gateway_reference || order.order_number;
      const recoverable = ['FAILED', 'CANCELLED'].includes(order.status) && !order.paid_at;
      if (isGatewayConfigured() && lookupId && !order.paid_at && ['QRIS', 'BANK_VA'].includes(order.payment_method) &&
          (order.status === 'PENDING' || recoverable)) {
        const provider = await getGatewayTransactionDetail(lookupId);
        const fraudStatus = String(provider.fraud_status || '').toLowerCase();
        const matches = Boolean(provider.txn_id) && provider.order_id === (order.gateway_reference || order.order_number) &&
          Number(provider.amount) === Number(order.total_amount);
        let discrepancy = internal?.discrepancy || null;
        state = internal?.state || 'REVIEW';

        if (!matches) {
          state = 'MISMATCH';
          discrepancy = 'Order ID, transaction ID, atau nominal Midtrans berbeda dengan nominal order.';
        } else if (fraudStatus === 'deny' || fraudStatus === 'challenge') {
          state = 'MISMATCH';
          discrepancy = 'Pembayaran memerlukan pemeriksaan fraud Midtrans.';
        } else {
          if (provider.txn_id && provider.txn_id !== order.gateway_txn_id) {
            const { error: saveError } = await admin.from('orders').update({ gateway_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
              .eq('id', order.id).in('status', recoverable ? ['FAILED', 'CANCELLED'] : ['PENDING']).is('paid_at', null);
            if (saveError) throw saveError;
          }

          if (provider.status === 'completed') {
            if (recoverable) {
              const { error: recoverError } = await admin.from('orders').update({ status: 'PENDING', updated_at: new Date().toISOString() })
                .eq('id', order.id).in('status', ['FAILED', 'CANCELLED']).is('paid_at', null);
              if (recoverError) throw recoverError;
            }
            const { data: current, error: currentError } = await admin.from('orders').select('status,paid_at').eq('id', order.id).maybeSingle();
            if (currentError) throw currentError;
            if (current?.paid_at && ['PROCESSING', 'COMPLETED'].includes(String(current.status))) {
              internalStatus = String(current.status);
              state = 'MATCHED';
            } else if (current?.status === 'PENDING' && !current.paid_at) {
              const { error: confirmError } = await admin.rpc('confirm_gateway_payment', { p_order_id: order.id });
              if (confirmError) throw confirmError;
              const { data: confirmed, error: confirmedError } = await admin.from('orders').select('status,paid_at').eq('id', order.id).maybeSingle();
              if (confirmedError) throw confirmedError;
              if (!confirmed?.paid_at || !['PROCESSING', 'COMPLETED'].includes(String(confirmed.status))) {
                throw Object.assign(new Error('ORDER_NOT_CONFIRMED'), { code: 'ORDER_NOT_CONFIRMED' });
              }
              internalStatus = String(confirmed.status);
              try { await fulfillPpobOrder(order.id); } catch (fulfillmentError: unknown) {
                console.error('[reconciliation/cron] fulfillment gagal setelah pembayaran dikonfirmasi', JSON.stringify({ order_id: order.id, code: errorCode(fulfillmentError) }));
              }
              state = 'MATCHED';
            } else {
              throw Object.assign(new Error('ORDER_NOT_RECOVERED'), { code: 'ORDER_NOT_RECOVERED' });
            }
          } else if (['expired', 'canceled', 'failed'].includes(provider.status) && order.status === 'PENDING') {
            const { error: terminalError } = await admin.from('orders').update({ status: 'FAILED', updated_at: new Date().toISOString() })
              .eq('id', order.id).eq('status', 'PENDING').is('paid_at', null);
            if (terminalError) throw terminalError;
            internalStatus = 'FAILED';
            discrepancy = 'Midtrans melaporkan pembayaran gagal, kedaluwarsa, atau dibatalkan.';
          }
        }

        const { data: latest } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'ORDER', p_source_id: order.id });
        if (matches && fraudStatus !== 'deny' && fraudStatus !== 'challenge') {
          state = latest?.state || state;
          discrepancy = latest?.discrepancy || discrepancy;
        }
        await admin.from('payment_reconciliation').upsert({
          source_type: 'ORDER', source_id: order.id, provider: GATEWAY_PROVIDER,
          internal_status: internalStatus, provider_status: provider.status,
          internal_amount: Number(order.total_amount), provider_amount: Number(provider.amount),
          wallet_amount: latest?.wallet_amount ?? internal?.wallet_amount ?? null, state, discrepancy,
          checked_at: new Date().toISOString(), metadata: { runner: 'v112-cron', order_number: order.order_number, gateway_method: order.gateway_method },
        }, { onConflict: 'source_type,source_id' });
      }
      checked.push({ type: 'ORDER', id: order.id, state });
    } catch (error: unknown) {
      errors.push({ type: 'ORDER', id: order.id, message: errorCode(error) });
    }
  }

  const { data: ppob } = await admin.from('ppob_transactions').select('id').order('created_at', { ascending: false }).limit(200);
  for (const transaction of ppob || []) {
    try {
      const { data } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'PPOB', p_source_id: transaction.id });
      checked.push({ type: 'PPOB', id: transaction.id, state: data?.state });
    } catch (error: unknown) {
      errors.push({ type: 'PPOB', id: transaction.id, message: errorCode(error) });
    }
  }

  return NextResponse.json({ ok: true, checked_count: checked.length, error_count: errors.length, errors, at: new Date().toISOString() });
}
