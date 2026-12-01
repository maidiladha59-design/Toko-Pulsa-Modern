"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "./ToastProvider";
import Icon from "@/components/icons/Icon";

export default function FavoriteButton({ productId }: { productId: string }) {
  const supabase = createClient();
  const toast = useToast();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || !active) return;
      const { data } = await supabase
        .from("product_favorites")
        .select("product_id")
        .eq("user_id", user.id)
        .eq("product_id", productId)
        .maybeSingle();
      if (active) setOn(Boolean(data));
    })();
    return () => { active = false; };
  }, [productId, supabase]);

  async function toggle(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toast.show("Login untuk menyimpan favorit.", "error");
        return;
      }
      const q = supabase.from("product_favorites");
      const { error } = on
        ? await q.delete().eq("user_id", user.id).eq("product_id", productId)
        : await q.insert({ user_id: user.id, product_id: productId });
      if (error) toast.show(error.message, "error");
      else setOn(!on);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={toggle}
      aria-label={on ? "Hapus dari favorit" : "Simpan ke favorit"}
      aria-pressed={on}
      className={`absolute right-2.5 top-2.5 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-app-border bg-app-surface/90 shadow-sm backdrop-blur-sm transition hover:scale-105 disabled:opacity-60 ${
        on ? "text-danger-500" : "text-app-muted hover:text-app-text"
      }`}
    >
      <Icon name={on ? "heart_fill" : "heart"} size={17} />
    </button>
  );
}