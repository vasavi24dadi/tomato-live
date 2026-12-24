const { z } = require('zod');
const { id, email, latitude, longitude } = require('../../utils/validation');

const role = z.enum(['customer', 'restaurant', 'rider', 'admin']);

const account = {
  name: z.string().trim().min(1).max(100),
  email,
  password: z
    .string()
    .min(8)
    .refine((value) => Buffer.byteLength(value) <= 72, {
      message: 'Must be at most 72 bytes',
    }),
};

// Admins are created with the admin script, never through public registration.
const registerBody = z.discriminatedUnion('role', [
  z.object({ role: z.literal('customer'), ...account }),
  z.object({ role: z.literal('rider'), ...account }),
  z.object({
    role: z.literal('restaurant'),
    ...account,
    lat: latitude,
    lng: longitude,
    prep_minutes: z.number().int().min(1).max(180).default(15),
  }),
]);

const loginBody = z.object({ email, password: z.string().min(1) });

const user = z.object({
  id,
  role,
  name: z.string(),
  email: z.string().nullable(),
});

const session = z.object({ user, token: z.string() });
const newAdmin = z.object(account);

module.exports = {
  role,
  registerBody,
  loginBody,
  user,
  session,
  newAdmin,
};
