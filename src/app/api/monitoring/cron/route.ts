import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { digiflazzPriceListCacheAgeMs, readDigiflazzPriceListCache } from '@/lib/ppob/digiflazz';

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && request.headers.get('authorization') === `Bearer ${secret}`);
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const admin = createAdminClient();
  const checks: any[] = [];
  const configured = Boolean(process.env.DIGIFLAZZ_USERNAME && process.env.DIGIFLAZZ_API_KEY);
  const started = Date.now();

  if (!configured) {
    const row = { provider: 'digiflazz', check_type: 'prepaid_pricelist', status: 'NOT_CONFIGURED', latency_ms: null, message: 'Credential Digiflazz belum dikonfigurasi.', metadata: { testing: process.env.DIGIFLAZZ_TESTING === 'true', source: 'cache' } };
    await admin.from('provider_health_checks').insert(row);
    checks.push(row);
  } else {
    try {
      const cache = await readDigiflazzPriceListCache(admin);
      const count = cache?.prepaid?.items.length || 0;
      const cacheAgeMs = digiflazzPriceListCacheAgeMs(cache, 'prepaid');
      const status = !cache ? 'DOWN' : count === 0 ? 'DEGRADED' : cacheAgeMs != null && cacheAgeMs <= 24 * 60 * 60 * 1000 ? 'UP' : cacheAgeMs != null && cacheAgeMs <= 7 * 24 * 60 * 60 * 1000 ? 'DEGRADED' : 'DOWN';
      const message = !cache
        ? 'Cache pricelist Digiflazz belum tersedia. Jalankan sinkronisasi PPOB.'
        : count === 0
          ? 'Cache pricelist Digiflazz tidak berisi SKU.'
          : `Memakai cache pricelist Digiflazz: ${count} SKU, diperbarui ${cache?.prepaid?.fetched_at || 'tidak diketahui'}.`;
      const row = { provider: 'digiflazz', check_type: 'prepaid_pricelist', status, latency_ms: Date.now() - started, message, metadata: { sku_count: count, cache_age_ms: cacheAgeMs, fetched_at: cache?.prepaid?.fetched_at || null, source: 'cache', testing: process.env.DIGIFLAZZ_TESTING === 'true' } };
      await admin.from('provider_health_checks').insert(row);
      checks.push(row);
      if (status !== 'UP') await admin.rpc('upsert_monitoring_alert', { p_fingerprint: 'provider:digiflazz:health', p_severity: status === 'DOWN' ? 'CRITICAL' : 'WARNING', p_category: 'PROVIDER', p_title: 'Digiflazz provider degraded', p_message: row.message, p_source: 'v55-monitoring' });
    } catch (error: any) {
      const row = { provider: 'digiflazz', check_type: 'prepaid_pricelist', status: 'DOWN', latency_ms: Date.now() - started, message: error?.message || 'Cache provider tidak dapat dibaca.', metadata: { source: 'cache', testing: process.env.DIGIFLAZZ_TESTING === 'true' } };
      await admin.from('provider_health_checks').insert(row);
      checks.push(row);
      await admin.rpc('upsert_monitoring_alert', { p_fingerprint: 'provider:digiflazz:health', p_severity: 'CRITICAL', p_category: 'PROVIDER', p_title: 'Digiflazz provider tidak tersedia', p_message: row.message, p_source: 'v55-monitoring' });
    }
  }
  return NextResponse.json({ ok: true, checked_at: new Date().toISOString(), checks });
}
