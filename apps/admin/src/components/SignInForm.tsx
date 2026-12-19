import { FormEvent, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logAuthEvent } from '../lib/activityLog';

type SignInFormProps = { client: SupabaseClient; onSignedIn: () => Promise<void> };

export function SignInForm({ client, onSignedIn }: SignInFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError('');
    const { error: signInError } = await client.auth.signInWithPassword({ email, password });
    if (signInError) {
      setError(signInError.message);
      setLoading(false);
      return;
    }
    await logAuthEvent('login');
    await onSignedIn();
    setLoading(false);
  }

  return <section className="auth-card"><style>{'.auth-form input[type="password"]::-ms-reveal{display:none}'}</style><h2>Sign in</h2><p>Use your Field Sales administrator account.</p><form className="auth-form" onSubmit={submit}><label>Email<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label><label>Password<span style={{ position: 'relative', display: 'block' }}><input required type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} style={{ width: '100%', paddingRight: '2.8rem', boxSizing: 'border-box' }} /><button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide password' : 'Show password'} style={{ position: 'absolute', right: '.5rem', top: '50%', transform: 'translateY(-50%)', width: 'auto', height: 'auto', minHeight: 0, margin: 0, padding: '.3rem', background: 'transparent', border: 'none', boxShadow: 'none', color: '#555', cursor: 'pointer', display: 'grid', placeItems: 'center' }}>{showPassword ? (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></svg>) : (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>)}</button></span></label>{error && <p className="error" role="alert">{error}</p>}<button type="submit" disabled={loading}>{loading ? 'Signing in…' : 'Sign in'}</button></form></section>;
}
