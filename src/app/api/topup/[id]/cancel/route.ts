import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { cancelSnapTransaction, getGatewayTransactionDetail, getSnapTokenFromRedirectUrl } from '@/lib/midtrans';

export async function POST(_: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: 'Silakan login terlebih dahulu.' }, { status: 401 });

  const { data: topup } = await supabase.from('topups')
    .select('id,status,amount,payment_amount,provider_order_id,provider_txn_id,gateway_snap_redirect_url')
    .eq('id', params.id).eq('user_id', user.id).maybeSingle();
  if (!topup) return NextResponse.json({ message: 'Top Up tidak ditemukan.' }, { status: 404 });

  if (topup.gateway_snap_redirect_url && ['PENDING', 'VERIFYING'].includes(topup.status)) {
    const lookupId = topup.provider_txn_id || topup.provider_order_id;
    if (!lookupId) return NextResponse.json({ message: 'Top Up ini sudah tidak bisa dibatalkan.' }, { status: 409 });

    try {
      const detail = await getGatewayTransactionDetail(lookupId);
      if (detail.order_id !== topup.provider_order_id || Number(detail.amount) !== Number(topup.payment_amount || topup.amount)) {
        return NextResponse.json({ message: 'Status pembayaran belum dapat diverifikasi. Coba lagi sebentar lagi.' }, { status: 409 });
      }
      if (detail.status === 'completed') {
        return NextResponse.json({ message: 'Pembayaran sudah diterima sehingga Top Up tidak dapat dibatalkan.' }, { status: 409 });
      }
      if (!['expired', 'canceled', 'cancelled', 'failed'].includes(detail.status)) {
        const token = getSnapTokenFromRedirectUrl(topup.gateway_snap_redirect_url);
        const cancellation = token ? await cancelSnapTransaction(token) : null;
        if (!cancellation?.success) {
          console.error('[topup/cancel] pembatalan Snap gagal', JSON.stringify({
            topup_id: topup.id,
            code: cancellation && !cancellation.success ? cancellation.code : 'SNAP_TOKEN_MISSING',
            http_status: cancellation && !cancellation.success ? cancellation.httpStatus : null,
            response_body: cancellation && !cancellation.success ? cancellation.responseBody : null,
          }));
          return NextResponse.json({ message: 'Sesi pembayaran belum dapat dibatalkan. Coba lagi sebentar lagi.' }, { status: 502 });
        }
      }
    } catch (error: any) {
      console.error('[topup/cancel] verifikasi status gagal', JSON.stringify({
        topup_id: topup.id,
        code: error?.code || null,
        http_status: error?.httpStatus ?? null,
        status_code: error?.statusCode ?? null,
        response_body: error?.responseBody ?? null,
      }));
      return NextResponse.json({ message: 'Status pembayaran belum dapat diverifikasi. Coba lagi sebentar lagi.' }, { status: 502 });
    }
  }

  const { data, error } = await supabase.rpc('cancel_own_topup', { p_topup_id: params.id });
  if (error) {
    const message = error.message.includes('TOPUP_NOT_CANCELLABLE')
      ? 'Top Up ini sudah tidak bisa dibatalkan.'
      : error.message.includes('TOPUP_NOT_FOUND')
        ? 'Top Up tidak ditemukan.'
        : 'Gagal membatalkan Top Up.';
    return NextResponse.json({ message }, { status: 400 });
  }
  return NextResponse.json({ topup: data });
}
