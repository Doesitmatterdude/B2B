import {
  adminLoginSchema,
  otpRequestSchema,
  otpVerifySchema,
} from '@bls/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { useAuth } from '@/hooks/use-auth';

type Mode = 'admin' | 'worker';

const inputClass =
  'h-11 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Login screen offering the two role-appropriate flows (Req 1): Admin
 * email/password and Worker phone OTP. Validation reuses the shared Zod schemas
 * (`@bls/shared`) on submit so the rules never drift from the API. RHF wiring is
 * intentionally light here; richer forms land with their feature flows.
 */
export function LoginPage() {
  const [mode, setMode] = useState<Mode>('worker');

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-lg">Bucato Laundry Service</CardTitle>
          <div className="flex gap-2 pt-2">
            <Button
              variant={mode === 'worker' ? 'default' : 'outline'}
              size="sm"
              data-testid="login-mode-worker"
              onClick={() => setMode('worker')}
            >
              Worker
            </Button>
            <Button
              variant={mode === 'admin' ? 'default' : 'outline'}
              size="sm"
              data-testid="login-mode-admin"
              onClick={() => setMode('admin')}
            >
              Admin
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {mode === 'admin' ? <AdminLoginForm /> : <WorkerOtpForm />}
        </CardContent>
      </Card>
    </div>
  );
}

function AdminLoginForm() {
  const { adminLogin } = useAuth();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<{
    email: string;
    password: string;
  }>({ defaultValues: { email: '', password: '' } });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    const parsed = adminLoginSchema.safeParse(values);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Invalid credentials');
      return;
    }
    try {
      await adminLogin(parsed.data);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Login failed');
    }
  });

  return (
    <form className="space-y-3" onSubmit={onSubmit} aria-label="admin login">
      <input
        className={inputClass}
        type="email"
        placeholder="Email"
        autoComplete="username"
        data-testid="admin-email"
        {...register('email')}
      />
      <input
        className={inputClass}
        type="password"
        placeholder="Password"
        autoComplete="current-password"
        data-testid="admin-password"
        {...register('password')}
      />
      {formError ? (
        <p className="text-sm text-destructive" data-testid="login-error">
          {formError}
        </p>
      ) : null}
      <Button
        type="submit"
        className="w-full"
        data-testid="admin-submit"
        disabled={formState.isSubmitting}
      >
        Sign in
      </Button>
    </form>
  );
}

function WorkerOtpForm() {
  const { requestOtp, verifyOtp } = useAuth();
  const [stage, setStage] = useState<'phone' | 'otp'>('phone');
  const [phone, setPhone] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, formState, getValues } = useForm<{
    phone: string;
    otp: string;
  }>({ defaultValues: { phone: '', otp: '' } });

  const submitPhone = handleSubmit(async () => {
    setFormError(null);
    const parsed = otpRequestSchema.safeParse({ phone: getValues('phone') });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Enter a valid phone');
      return;
    }
    try {
      await requestOtp(parsed.data.phone);
      setPhone(parsed.data.phone);
      setStage('otp');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not send OTP');
    }
  });

  const submitOtp = handleSubmit(async () => {
    setFormError(null);
    const parsed = otpVerifySchema.safeParse({ phone, otp: getValues('otp') });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Enter the 6-digit code');
      return;
    }
    try {
      await verifyOtp(parsed.data);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Invalid code');
    }
  });

  return (
    <form
      className="space-y-3"
      onSubmit={stage === 'phone' ? submitPhone : submitOtp}
      aria-label="worker login"
    >
      <input
        className={cn(inputClass, stage === 'otp' && 'opacity-60')}
        type="tel"
        placeholder="Phone number"
        autoComplete="tel"
        readOnly={stage === 'otp'}
        data-testid="worker-phone"
        {...register('phone')}
      />
      {stage === 'otp' ? (
        <input
          className={inputClass}
          inputMode="numeric"
          maxLength={6}
          placeholder="6-digit code"
          autoComplete="one-time-code"
          data-testid="worker-otp"
          {...register('otp')}
        />
      ) : null}
      {formError ? (
        <p className="text-sm text-destructive" data-testid="login-error">
          {formError}
        </p>
      ) : null}
      <Button
        type="submit"
        className="w-full"
        data-testid="worker-submit"
        disabled={formState.isSubmitting}
      >
        {stage === 'phone' ? 'Send code' : 'Verify & sign in'}
      </Button>
    </form>
  );
}
