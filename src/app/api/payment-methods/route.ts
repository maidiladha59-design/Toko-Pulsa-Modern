import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ACTIVE_PAYMENT_METHODS } from "@/lib/payment-methods";

export async function GET() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: "Silakan login terlebih dahulu." }, { status: 401 });

  const { data, error } = await supabase
    .from("topup_payment_methods")
    .select("provider_method,label,description,payment_type,sort_order,is_active")
    .in("provider_method", ACTIVE_PAYMENT_METHODS.map((method) => method.code));
  if (error) return NextResponse.json({ message: "Gagal memuat metode pembayaran." }, { status: 500 });

  const admin = createAdminClient();
  const { data: fees, error: feeError } = await admin
    .from("payment_channel_fees")
    .select("channel_code,is_active")
    .in("channel_code", ACTIVE_PAYMENT_METHODS.map((method) => method.code));
  if (feeError) return NextResponse.json({ message: "Gagal memuat status metode pembayaran." }, { status: 500 });

  const rows = new Map((data || []).map((row) => [row.provider_method, row]));
  const feeState = new Map((fees || []).map((row) => [row.channel_code, Boolean(row.is_active)]));
  const methods = ACTIVE_PAYMENT_METHODS
    .map((definition) => {
      const row = rows.get(definition.code);
      if (row?.is_active === false || feeState.get(definition.code) === false) return null;
      return {
        provider_method: definition.code,
        label: row?.label || definition.label,
        description: row?.description || definition.description,
        payment_type: row?.payment_type || definition.payment_type,
        sort_order: row?.sort_order ?? definition.sort_order,
      };
    })
    .filter((method): method is NonNullable<typeof method> => Boolean(method))
    .sort((a, b) => a.sort_order - b.sort_order);

  return NextResponse.json({ methods });
}
