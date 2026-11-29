import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getGatewayTransactionDetail, isGatewayConfigured, GATEWAY_PROVIDER } from '@/lib/midtrans';

const ACTIVE_STATUSES = ['PENDING', 'VERIFYING'];

export async function GET() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: 'Silakan login terlebih dahulu.' }, { status: 401 });

  if (isGatewayConfigured()) {
    const admin = createAdminClient();
    const { data: pending } = await admin.from('topups')
      .select('id,amount,payment_amount,payment_method,provider_order_id,provider_txn_id,status')
      .eq('user_id', user.id)
      .eq('provider', GATEWAY_PROVIDER)
      .in('status', ACTIVE_STATUSES)
      .order('created_at', { ascending: false })
      .limit(5);

    for (const topup of pending || []) {
      const lookupId = topup.provider_txn_id || topup.provider_order_id;
      if (!lookupId) continue;
      try {
        const detail = await getGatewayTransactionDetail(lookupId);
        if (detail.order_id !== topup.provider_order_id || Number(detail.amount) !== Number(topup.payment_amount || topup.amount)) {
          console.error('[topup/history] respons status tidak cocok', JSON.stringify({ topup_id: topup.id, order_id: topup.provider_order_id }));
          continue;
        }

        if (detail.txn_id) {
          await admin.from('topups').update({ provider_txn_id: detail.txn_id, updated_at: new Date().toISOString() })
            .eq('id', topup.id).in('status', ACTIVE_STATUSES);
        }

        if (detail.status === 'completed') {
          const { error } = await admin.rpc('confirm_gateway_topup', {
            p_topup_id: topup.id,
            p_payment_method: topup.payment_method || 'qris',
            p_completed_at: detail.completed_at || new Date().toISOString(),
          });
          if (error) console.error('[topup/history] konfirmasi gagal', JSON.stringify({ topup_id: topup.id, code: error.code || 'CONFIRM_FAILED' }));
        } else if (['expired', 'canceled', 'cancelled', 'failed'].includes(detail.status)) {
          const status = detail.status === 'expired' ? 'EXPIRED' : detail.status === 'failed' ? 'REJECTED' : 'CANCELLED';
          await admin.from('topups').update({ status, updated_at: new Date().toISOString() })
            .eq('id', topup.id).in('status', ACTIVE_STATUSES);
        }
      } catch (error: any) {
        console.error('[topup/history] pemeriksaan status gagal', JSON.stringify({
          topup_id: topup.id,
          code: error?.code || null,
          http_status: error?.httpStatus ?? null,
          status_code: error?.statusCode ?? null,
          response_body: error?.responseBody ?? null,
        }));
      }
    }
  }

  const { data, error } = await supabase.from('topups')
    .select('id,amount,admin_fee,payment_amount,status,provider_order_id,payment_method,payment_number,gateway_snap_redirect_url,gateway_fee,gateway_total_payment,fee_snapshot,expires_at,created_at,updated_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ message: 'Riwayat Top Up belum dapat dimuat. Silakan coba lagi.' }, { status: 500 });

  const topups = (data || []).map((topup: any) => {
    const active = ACTIVE_STATUSES.includes(String(topup.status));
    return {
      ...topup,
      payment_number: active ? topup.payment_number : null,
      gateway_snap_redirect_url: active ? topup.gateway_snap_redirect_url : null,
    };
  });
  return NextResponse.json({ topups });
}
