import React from 'react';
import { LegalDocument, type LegalSection } from '../src/components/legal/LegalDocument';
import { PRIVACY_NOTICE_VERSION } from '../src/features/onboarding/noticeAcknowledgement';

const SECTIONS: readonly LegalSection[] = [
  {
    title: 'Your privacy at a glance',
    paragraphs: [
      'Interview Station is for university applicants, including students under 18. We use the same private account settings for everyone and do not ask for your date of birth. Other candidates cannot see your answers or progress. We do not use advertising trackers, sell your data, or publish a public candidate profile.',
      'We need your email to protect your account. You can practise with made-up examples and type instead of using the microphone. Your submitted answer goes to an AI provider for feedback. We keep your scores, explanations, and short answer excerpts; the full transcript is deleted after scoring or within 24 hours if scoring is unresolved. Never include real patient information or anything sensitive.',
      'AI feedback can be wrong and does not decide your university admission. If you are unsure about sharing something, leave it out and ask a parent, teacher, or trusted adult. You can ask the founding team for help with your information or to close your account.',
    ],
  },
  {
    title: 'Who operates this preview',
    paragraphs: [
      'The Interview Station founding team operates this interview-practice beta and decides how beta data is used. You can create an account through public registration or accept an invitation. The legal operating person or company has not yet been finalized in this draft. Contact interviewstation.admin@gmail.com for support, privacy questions, or requests about your information.',
      'This notice describes the data flows in the public interview-practice service.',
    ],
  },
  {
    title: 'Information we collect',
    paragraphs: ['We collect only information used to operate, secure, and evaluate the preview.'],
    points: [
      'Account and profile data: email address, an optional profile name, target university, entry year, onboarding status, role, and account timestamps. Registration does not request your date of birth or a real name.',
      'Practice data: selected question and category, session timing and status, AI-generated rubric scores, per-criterion justifications, supporting answer excerpts of up to 300 characters per criterion, and progress summaries. Our application and database never store raw MMI audio; we delete the full MMI transcript immediately after successful scoring and within 24 hours when unresolved. Supporting excerpts remain with your feedback.',
      'Content operations: questions, guidance notes, tags, draft or published status, and configuration actions submitted by authorized administrators.',
      'Tester reports: category, severity, screen, message, app version, reply permission, and account ID. The review API hides the account ID when reply permission is off.',
      'Technical records: security, authentication, delivery, and error metadata processed by our hosting and backend providers. The app does not intentionally attach screenshots, browser logs, access tokens, answers, or transcripts to tester reports.',
      'Runtime monitoring: for signed-in accounts, we count unexpected app errors using the account ID, hour, fixed error category, and broad screen area. These counters do not contain error messages, stack traces, URLs, query strings, invitation links, answers, or recordings. Administrators see aggregate counts. Independent GitHub health checks receive service health states only, without candidate data.',
      'Feedback allowances: private records count each account’s daily feedback use and keep response IDs with the time each answer first entered scoring. No answer text is added to these records. The allowance screen receives only your own remaining counts, reset time, and availability; it cannot request another account’s counts.',
    ],
  },
  {
    title: 'How and why we use information',
    paragraphs: [
      'We use account and practice information to provide interview practice, authenticate users, restore sessions, produce feedback, show progress, operate the question desk, prevent abuse, diagnose failures, and improve the product.',
      'The provisional legal bases are providing the requested service where applicable and the founding team’s legitimate interests in operating, securing, and evaluating the product. These bases and how they apply to younger users require qualified review. Reading this notice is not consent to optional marketing or tracking. Reply permission controls whether an administrator receives your account ID with a tester report.',
      'AI scores are formative and do not produce legal or similarly significant decisions about you. They are not used to decide medical treatment, employment, education admission, credit, or access to a public service.',
    ],
  },
  {
    title: 'Service providers and AI processing',
    paragraphs: [
      'Cloudflare serves the website. Its Turnstile security check helps protect account registration, sign-in, and password recovery. Supabase manages accounts and runs our database and server functions. The primary production database is hosted in Singapore.',
      'If paid plans or trials are offered, Stripe handles checkout and subscription payments. The billing service links your account to Stripe customer, checkout and subscription identifiers, plan, status and access dates. Trial checks store coded identifiers derived from email and card information to prevent repeat claims. Contact support about billing records when you request an export or close an account.',
      'Resend delivers account invitations, confirmation messages, and password-reset emails for the main application. Resend processes the recipient email address, message content, account-action link, and delivery metadata. If you email our Gmail support address, Google and the team members with access to the mailbox handle your message and any information you include. Do not send passwords, sign-in links, or real patient details to support.',
      'For AI feedback, our server sends the interview prompt, marking criteria, and your submitted answer to OpenAI. If you use browser speech recognition, your browser or its speech provider may also process your voice. You can type your answer instead. The administrator-only model comparison uses the same Supabase project and practice history as the main app.',
      'Providers may process information in countries outside your own. The database location applies to our primary database. Other services, including AI scoring and email delivery, may process information elsewhere. You can contact the founding team about transfers and safeguards.',
    ],
  },
  {
    title: 'Browser storage and security',
    paragraphs: [
      'On the web, the authentication session is stored in browser session storage so it can survive a refresh in the same tab and is not intentionally kept as a long-lived local-storage login. Explicit sign-out removes the session.',
      'We use authorization checks, row-level security, fixed server response shapes, rate limits, and server-owned scoring controls. No internet service is risk-free; report suspected unauthorized access to interviewstation.admin@gmail.com and avoid entering real patient data.',
    ],
  },
  {
    title: 'Retention and your choices',
    paragraphs: [
      'The runtime-error counters are retained for seven full UTC days plus the current day, up to eight days while the daily cleanup is healthy. Aggregate activity and cost views use existing account and practice records; we do not add advertising trackers or session replay.',
      'Daily feedback-use records and first-admission response IDs and timestamps are kept for seven full UTC days plus the current day, up to eight days while the daily cleanup is healthy. They enforce fair-use limits and protect the shared service from excess spending. They do not add answer text or make your records public.',
      'If you contact support, the founding team aims to delete its Gmail copy within 30 days after closing the request. Resend delivery logs and provider backups follow separate schedules. The team has not confirmed the account-specific expiry periods. Expiry of an account-action link does not remove delivered mail from your inbox.',
      'Structured practice outcomes, bounded supporting answer excerpts, and scoring justifications form your practice history and are kept for the lifetime of your account. When you ask us to close your account, we verify the request and delete this history with your account. Our application and database delete the full MMI transcript immediately after successful scoring and within 24 hours when unresolved; raw MMI audio is never stored by us. Supporting excerpts remain with your feedback and may include a complete short answer. External speech and AI providers may retain or process data under their own terms.',
      'Ask the founding team to access, correct, export, restrict, object to use of, or delete information associated with your account. The available rights depend on the applicable law and legal basis. You may also raise a concern with the relevant data-protection authority; UK participants can contact the Information Commissioner’s Office.',
    ],
  },
  {
    title: 'Scope and changes',
    paragraphs: [
      'This service is open to UK pre-university applicants, including students under 18, through public registration and invitations. We use the same privacy defaults across accounts and do not collect age information. A children’s data protection impact assessment and review of the operator, contact, providers, legal bases, and retention decisions are outstanding. We will explain material changes in the app or through the working contact channel.',
    ],
  },
];

export default function PrivacyScreen() {
  return (
    <LegalDocument
      code={`PRIVACY / ${PRIVACY_NOTICE_VERSION}`}
      title="Privacy notice"
      effectiveDate="5 December 2026"
      reviewNotice="Updated to identify the AI scoring provider and database location. For support and privacy requests, email interviewstation.admin@gmail.com. Controller identity, legal bases, transfer safeguards, account-specific provider retention, and children's data protection assessment await confirmation."
      sections={SECTIONS}
    />
  );
}
