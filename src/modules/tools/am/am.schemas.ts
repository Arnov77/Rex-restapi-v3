import { z } from 'zod';

/** Format accepted for a caller-supplied order id. */
const OrderId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    'orderId hanya boleh huruf, angka, titik, titik dua, garis bawah, strip.',
  )
  .describe('Order ID yang dipakai verifyPurchase (opsional, default neo-<hex>)');

export const SendLinkBody = z.object({
  email: z.string().trim().toLowerCase().email().describe('Email akun Alight Motion'),
  orderId: OrderId.optional(),
});

export const VerifyBody = z.object({
  email: z.string().trim().toLowerCase().email().describe('Email yang sama saat send-link'),
  magicLink: z
    .string()
    .trim()
    .min(5)
    .describe('URL magic link dari email, atau oobCode mentah'),
  orderId: OrderId.optional().describe('Menimpa orderId yang dikirim ke send-link'),
});

export type SendLinkBody = z.infer<typeof SendLinkBody>;
export type VerifyBody = z.infer<typeof VerifyBody>;
