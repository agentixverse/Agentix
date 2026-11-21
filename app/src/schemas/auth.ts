import { z } from "zod";

/**
 * The password minimum, exported so the form can STATE the rule rather than
 * only enforce it.
 *
 * One constant, two consumers: the validator that rejects and the hint that
 * warns. Writing "at least 6 characters" as prose next to a `.min(6)` would
 * put the number in two places, and the day one moved the UI would confidently
 * describe a rule the system no longer had.
 */
export const PASSWORD_MIN_LENGTH = 6;

// Login form schema
export const loginSchema = z.object({
  email: z
    .string()
    .min(1, "Email is required")
    .email("Please enter a valid email address"),
  password: z
    .string()
    .min(
      PASSWORD_MIN_LENGTH,
      `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`
    )
    .max(100, "Password must be less than 100 characters"),
});

// Register form schema
export const registerSchema = z
  .object({
    email: z
      .string()
      .min(1, "Email is required")
      .email("Please enter a valid email address"),
    password: z
      .string()
      .min(
        PASSWORD_MIN_LENGTH,
        `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`
      )
      .max(100, "Password must be less than 100 characters"),
    confirmPassword: z
      .string()
      .min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

// Type exports
export type LoginFormData = z.infer<typeof loginSchema>;
export type RegisterFormData = z.infer<typeof registerSchema>;