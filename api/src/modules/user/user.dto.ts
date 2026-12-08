import { z } from 'zod';

import { Role, VerificationLevel, UserStatus } from './user.model';

// Registration DTO
export const RegisterUserDTO = z.object({
  nationalId: z.string().trim().min(1, 'National ID is required'),

  fullName: z.string().trim().min(1, 'Full name is required'),

  phoneNumber: z.string().trim().min(1, 'Phone number is required'),

  email: z.string().trim().email('Invalid email address'),

  password: z.string().min(8, 'Password must be at least 8 characters'),

  // Prevent users from registering with privileged roles.
  role: z.literal(Role.Customer).default(Role.Customer),
});

export type RegisterUserDTOType = z.infer<typeof RegisterUserDTO>;

// Login DTO
export const LoginDTO = z.object({
  email: z.string().trim().email('Invalid email address'),

  password: z.string().min(1, 'Password is required'),
});

export type LoginDTOType = z.infer<typeof LoginDTO>;

// Block User DTO
export const BlockUserDTO = z.object({
  reason: z.string().trim().min(1, 'Block reason is required'),

  blockedUntil: z.string().datetime({ offset: true }).optional(),
});

export type BlockUserDTOType = z.infer<typeof BlockUserDTO>;

// User Response DTO
export type UserDTO = {
  id: string;

  nationalId: string;
  fullName: string;
  phoneNumber: string;
  email: string;

  role: Role;
  verificationLevel: VerificationLevel;
  status: UserStatus;

  blockedUntil: Date | null;
  blockReason: string | null;

  createdAt: Date;
  updatedAt: Date;
};
