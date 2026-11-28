import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getGatewayTransactionDetail, isGatewayConfigured, GATEWAY_PROVIDER } from '@/lib/midtrans';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && request.headers.get('authorization') === `Bearer ${secret}`);
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 });
  const admin = createAdminClient();
  const checked: Array<{ type: string; id: string; state?: string }> = [];
  const errors: Array<{ type: string; id: string; message: string }> = [];
  const activeStatuses = ['PENDING', 'VERIFYING'];

  const { data: topups } = await admin.from('topups')
    .select('id,status,amount,payment_amount,provider,provider_order_id,provider_txn_id,payment_method,expires_at,created_at')
    .eq('provider', GATEWAY_PROVIDER)
    .not('provider_order_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(150);

  for (const topup of topups || []) {
    try {
      const lookupId = topup.provider_txn_id || topup.provider_order_id;
      const provider = isGatewayConfigured() && activeStatuses.includes(topup.status) && lookupId
        ? await getGatewayTransactionDetail(lookupId)
        : null;
      let internalStatus = topup.status;

      if (provider?.txn_id && provider.txn_id !== topup.provider_txn_id) {
        await admin.from('topups').update({ provider_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
          .eq('id', topup.id).in('status', activeStatuses);
      }

      if (activeStatuses.includes(topup.status) && topup.expires_at && new Date(topup.expires_at).getTime() <= Date.now() &&
          (!provider || provider.status === 'pending')) {
        await admin.from('topups').update({ status: 'EXPIRED', updated_at: new Date().toISOString() })
          .eq('id', topup.id).in('status', activeStatuses);
        internalStatus = 'EXPIRED';
      }

      const { data: internal } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'TOPUP', p_source_id: topup.id });
      if (provider) {
        let state = internal?.state || 'REVIEW';
        let discrepancy = internal?.discrepancy || null;
        const internalAmount = Number(topup.payment_amount || topup.amount);
        const providerAmount = Number(provider.amount);
        if (provider.order_id !== topup.provider_order_id || providerAmount !== internalAmount) {
          state = 'MISMATCH';
          discrepancy = 'Order ID atau nominal Midtrans berbeda dengan data internal.';
        } else if (provider.status === 'completed' && topup.status !== 'APPROVED') {
          state = 'MISMATCH';
          discrepancy = 'Midtrans completed tetapi Top Up belum APPROVED; webhook mungkin terlewat.';
        }
        await admin.from('payment_reconciliation').upsert({
          source_type: 'TOPUP', source_id: topup.id, provider: GATEWAY_PROVIDER,
          internal_status: internalStatus, provider_status: provider.status,
          internal_amount: internalAmount, provider_amount: providerAmount,
          wallet_amount: internal?.wallet_amount ?? null, state, discrepancy,
          checked_at: new Date().toISOString(), metadata: { runner: 'v112-cron', payment_method: topup.payment_method },
        }, { onConflict: 'source_type,source_id' });
        checked.push({ type: 'TOPUP', id: topup.id, state });
      } else {
        checked.push({ type: 'TOPUP', id: topup.id, state: internal?.state });
      }
    } catch (error: any) {
      errors.push({ type: 'TOPUP', id: topup.id, message: String(error?.message || error) });
    }
  }

  const { data: orders } = await admin.from('orders')
    .select('id,order_number,status,total_amount,payment_method,gateway_method,gateway_reference,gateway_txn_id,created_at')
    .order('created_at', { ascending: false })
    .limit(150);

  for (const order of orders || []) {
    try {
      const { data: internal } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'ORDER', p_source_id: order.id });
      let state = internal?.state;
      const lookupId = order.gateway_txn_id || order.gateway_reference || order.order_number;
      if (isGatewayConfigured() && lookupId && ['QRIS', 'BANK_VA'].includes(order.payment_method) && ['PENDING', 'PROCESSING'].includes(order.status)) {
        const provider = await getGatewayTransactionDetail(lookupId);
        if (provider.txn_id && provider.txn_id !== order.gateway_txn_id) {
          await admin.from('orders').update({ gateway_txn_id: provider.txn_id, updated_at: new Date().toISOString() })
            .eq('id', order.id).eq('status', 'PENDING');
        }
        let discrepancy = internal?.discrepancy || null;
        state = internal?.state || 'REVIEW';
        if (provider.order_id !== (order.gateway_reference || order.order_number) || Number(provider.amount) !== Number(order.total_amount)) {
          state = 'MISMATCH';
          discrepancy = 'Order ID atau nominal Midtrans berbeda dengan nominal order.';
        } else if (provider.status === 'completed' && order.status === 'PENDING') {
          state = 'MISMATCH';
          discrepancy = 'Midtrans completed tetapi order masih PENDING; webhook mungkin terlewat.';
        }
        await admin.from('payment_reconciliation').upsert({
          source_type: 'ORDER', source_id: order.id, provider: GATEWAY_PROVIDER,
          internal_status: order.status, provider_status: provider.status,
          internal_amount: Number(order.total_amount), provider_amount: Number(provider.amount),
          wallet_amount: internal?.wallet_amount ?? null, state, discrepancy,
          checked_at: new Date().toISOString(), metadata: { runner: 'v112-cron', order_number: order.order_number, gateway_method: order.gateway_method },
        }, { onConflict: 'source_type,source_id' });
      }
      checked.push({ type: 'ORDER', id: order.id, state });
    } catch (error: any) {
      errors.push({ type: 'ORDER', id: order.id, message: String(error?.message || error) });
    }
  }

  const { data: ppob } = await admin.from('ppob_transactions').select('id').order('created_at', { ascending: false }).limit(200);
  for (const transaction of ppob || []) {
    try {
      const { data } = await admin.rpc('reconcile_internal_financial_record', { p_source_type: 'PPOB', p_source_id: transaction.id });
      checked.push({ type: 'PPOB', id: transaction.id, state: data?.state });
    } catch (error: any) {
      errors.push({ type: 'PPOB', id: transaction.id, message: String(error?.message || error) });
    }
  }

  return NextResponse.json({ ok: true, checked_count: checked.length, error_count: errors.length, errors, at: new Date().toISOString() });
}
