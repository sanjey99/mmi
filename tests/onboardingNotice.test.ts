import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PRIVACY_NOTICE_VERSION,
  completeCandidateOnboarding,
  getCandidateOnboardingNoticeStatus,
} from '../src/features/onboarding/noticeAcknowledgement';

describe('candidate onboarding notice acknowledgement', () => {
  it('uses a station-insert guard, preserving the deployed start RPC implementation', () => {
    const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261204000000_candidate_mmi_notice_acknowledgement.sql'), 'utf8');

    expect(migration).toMatch(/CREATE TRIGGER candidate_mmi_station_notice_acknowledgement\s+BEFORE INSERT/i);
    expect(migration).toMatch(/candidate_privacy_notice_reacknowledgement_required/i);
    expect(migration).not.toMatch(/CREATE OR REPLACE FUNCTION public\.start_candidate_mmi_station_session/i);
    expect(migration).toContain('If paid plans or trials are offered, Stripe handles checkout and subscription payments.');
  });

  it('keeps the database notice snapshot aligned with every visible privacy section string', () => {
    const privacyScreen = readFileSync(resolve(process.cwd(), 'app/privacy.tsx'), 'utf8');
    const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261212000000_support_contact_privacy_notice.sql'), 'utf8');
    expect(PRIVACY_NOTICE_VERSION).toBe('2026-12-12.2');
    const termsScreen = readFileSync(resolve(process.cwd(), 'app/terms.tsx'), 'utf8');
    for (const document of [privacyScreen, termsScreen]) {
      expect(document).toContain('sanjey@theinterviewstation.com');
      expect(document).not.toContain('interviewstation.admin@gmail.com');
    }
    expect(privacyScreen).toContain('Dharun Thambiayah');
    expect(privacyScreen).toContain('30 days');
    expect(privacyScreen).toContain('180 days from the date you claim the trial');
    expect(privacyScreen).toContain('next daily cleanup');
    expect(privacyScreen).toContain('180 days after checkout started');
    expect(privacyScreen).toContain('seven days');
    expect(privacyScreen).toContain('OpenAI');
    expect(privacyScreen).toContain('Singapore');
    const sections = privacyScreen.slice(privacyScreen.indexOf('const SECTIONS:'), privacyScreen.indexOf('export default'));
    const visibleStrings = [...sections.matchAll(/'((?:\\'|[^'])*)'/g)]
      .map(match => match[1].replaceAll("\\'", "'"));
    const normalize = (value: string) => value.replaceAll(/\s+/g, ' ').trim();
    const snapshot = migration.split('$notice$')[1];
    const header = [
      privacyScreen.match(/title="([^"]+)"/)?.[1],
      'PRIVACY / ' + PRIVACY_NOTICE_VERSION,
      privacyScreen.match(/effectiveDate="([^"]+)"/)?.[1],
      privacyScreen.match(/reviewNotice="([^"]+)"/)?.[1],
    ];
    expect(visibleStrings.length).toBeGreaterThan(20);
    expect(normalize(snapshot)).toEqual(normalize([...header, ...visibleStrings].join(' ')));
  });

  it('acknowledges the version rendered in the privacy screen through the server RPC', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: { acknowledgementRequired: true, noticeVersion: PRIVACY_NOTICE_VERSION }, error: null })
      .mockResolvedValueOnce({ data: { acknowledged: true }, error: null });

    await expect(getCandidateOnboardingNoticeStatus({ rpc })).resolves.toEqual({
      acknowledgementRequired: true,
      noticeVersion: PRIVACY_NOTICE_VERSION,
    });

    await expect(completeCandidateOnboarding({ rpc }, {
      universityTarget: 'Oxford',
      entryYear: 2027,
    })).resolves.toEqual({ acknowledged: true });

    expect(rpc).toHaveBeenLastCalledWith('complete_candidate_onboarding', {
      p_university_target: 'oxford',
      p_entry_year: 2027,
      p_privacy_notice_version: PRIVACY_NOTICE_VERSION,
    });
  });

  it('rejects malformed client input and preserves a server rejection', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'candidate_privacy_notice_not_current' },
    });

    await expect(completeCandidateOnboarding({ rpc }, {
      universityTarget: 'Unknown school',
      entryYear: 2027,
    })).rejects.toThrow('Choose a listed target university.');
    expect(rpc).not.toHaveBeenCalled();

    await expect(completeCandidateOnboarding({ rpc }, {
      universityTarget: 'Oxford',
      entryYear: 2027,
    })).rejects.toEqual({ code: 'P0001', message: 'candidate_privacy_notice_not_current' });
  });

  it('fails closed when the server would acknowledge a version this app does not display', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { acknowledgementRequired: false, noticeVersion: '2027-01-01.1' },
      error: null,
    });

    await expect(getCandidateOnboardingNoticeStatus({ rpc })).rejects.toThrow(
      'The privacy notice acknowledgement could not be verified.',
    );
  });
});
