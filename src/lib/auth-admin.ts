export interface AuthAdmin {
  /**
   * Emails an invite link that lands on the site URL (the frontend's set-password page). Says
   * 'exists' when Supabase already has a confirmed account for the address, and sends nothing.
   * An unconfirmed invitee gets a fresh link.
   */
  invite: (email: string, fullName: string | null) => Promise<'sent' | 'exists'>;
}

/** Supabase Auth's admin API, with the secret key. Only invites, for now (D23). */
export function createAuthAdmin(supabaseUrl: string, secretKey: string | undefined): AuthAdmin {
  return {
    invite: async (email, fullName) => {
      if (!secretKey) throw new Error('SUPABASE_SECRET_KEY is not set, so invites are off');
      const res = await fetch(`${supabaseUrl}/auth/v1/invite`, {
        method: 'POST',
        headers: { apikey: secretKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, data: fullName ? { full_name: fullName } : {} }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return 'sent';
      if (res.status === 422) {
        const { error_code } = (await res.json().catch(() => ({}))) as { error_code?: string };
        if (error_code === 'email_exists') return 'exists';
      }
      // The body can echo the address; the status is enough to debug with.
      throw new Error(`Supabase Auth refused the invite (${res.status})`);
    },
  };
}
