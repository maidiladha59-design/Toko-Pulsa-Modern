export const ACTIVE_PAYMENT_METHODS = [
  {
    code: "bsi_va",
    label: "Virtual Account BSI",
    description: "Bayar melalui Virtual Account BSI",
    payment_type: "VA",
    snap_channel: "bsi_va",
    fee_group: "bank",
    sort_order: 10,
  },
  {
    code: "cimb_va",
    label: "Virtual Account CIMB Niaga",
    description: "Bayar melalui Virtual Account CIMB Niaga",
    payment_type: "VA",
    snap_channel: "cimb_va",
    fee_group: "bank",
    sort_order: 20,
  },
  {
    code: "bni_va",
    label: "Virtual Account BNI",
    description: "Bayar melalui Virtual Account BNI",
    payment_type: "VA",
    snap_channel: "bni_va",
    fee_group: "bank",
    sort_order: 30,
  },
  {
    code: "bri_va",
    label: "Virtual Account BRI",
    description: "Bayar melalui Virtual Account BRI",
    payment_type: "VA",
    snap_channel: "bri_va",
    fee_group: "bank",
    sort_order: 40,
  },
  {
    code: "mandiri_bill",
    label: "Mandiri Bill",
    description: "Bayar melalui Mandiri Bill",
    payment_type: "VA",
    snap_channel: "echannel",
    fee_group: "bank",
    sort_order: 50,
  },
  {
    code: "permata_va",
    label: "Virtual Account PermataBank",
    description: "Bayar melalui Virtual Account PermataBank",
    payment_type: "VA",
    snap_channel: "permata_va",
    fee_group: "bank",
    sort_order: 60,
  },
  {
    code: "gopay",
    label: "GoPay",
    description: "Bayar melalui aplikasi GoPay",
    payment_type: "EWALLET",
    snap_channel: "gopay",
    fee_group: "qris",
    sort_order: 70,
  },
  {
    code: "qris",
    label: "GoPay Dynamic QRIS",
    description: "Bayar dengan QRIS dari GoPay",
    payment_type: "QRIS",
    snap_channel: "gopay",
    fee_group: "qris",
    sort_order: 80,
  },
] as const;

export type ActivePaymentMethod = (typeof ACTIVE_PAYMENT_METHODS)[number];
export type GatewayMethod = ActivePaymentMethod["code"];

export const GATEWAY_METHODS = ACTIVE_PAYMENT_METHODS.map((method) => method.code) as [
  GatewayMethod,
  ...GatewayMethod[],
];

export function isGatewayMethod(value: unknown): value is GatewayMethod {
  return ACTIVE_PAYMENT_METHODS.some((method) => method.code === value);
}

export function getActivePaymentMethod(value: unknown): ActivePaymentMethod | null {
  return ACTIVE_PAYMENT_METHODS.find((method) => method.code === value) ?? null;
}
