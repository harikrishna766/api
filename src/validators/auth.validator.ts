import { z } from 'zod';

export const loginSchema = z.object({
  user_id: z.string({ error: 'user_id is required' }).trim().min(1, 'user_id is required').max(100),
  password: z.string({ error: 'password is required' }).min(1, 'password is required').max(255),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const PASSWORD_RULES =
  'new_password must be 8-64 characters with at least one uppercase letter, one lowercase letter, one digit and one special character';

export const changePasswordSchema = z
  .object({
    current_password: z
      .string({ error: 'current_password is required' })
      .min(1, 'current_password is required')
      .max(255),
    new_password: z
      .string({ error: 'new_password is required' })
      .refine(
        (v) =>
          v.length >= 8 &&
          v.length <= 64 &&
          /[A-Z]/.test(v) &&
          /[a-z]/.test(v) &&
          /\d/.test(v) &&
          /[^A-Za-z0-9\s]/.test(v),
        PASSWORD_RULES,
      )
      .refine((v) => !/\s/.test(v), 'new_password must not contain spaces'),
    confirm_password: z.string({ error: 'confirm_password is required' }).min(1, 'confirm_password is required'),
  })
  .superRefine((v, ctx) => {
    if (v.new_password !== v.confirm_password) {
      ctx.addIssue({ code: 'custom', path: ['confirm_password'], message: 'confirm_password does not match new_password' });
    }
    if (v.new_password === v.current_password) {
      ctx.addIssue({ code: 'custom', path: ['new_password'], message: 'new_password must be different from current_password' });
    }
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
