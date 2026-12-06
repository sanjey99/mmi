import React from 'react';
import { LegalDocument, type LegalSection } from '../src/components/legal/LegalDocument';

const SECTIONS: readonly LegalSection[] = [
  {
    title: 'Beta terms',
    paragraphs: [
      'These terms cover Interview Station, an English-language interview-practice service for university applicants, including pre-university students under 18. You may join through an invitation or public registration when it is available. Ask a parent, teacher, or trusted adult if anything is unclear.',
      'Dharun Thambiayah is the seller of Interview Station subscriptions. The business address is 221 Exeter Road, HA2 9PF, United Kingdom. For subscription questions, complaints, account help, or privacy requests, contact interviewstation.admin@gmail.com. The Privacy Notice explains how the service uses your information.',
    ],
  },
  {
    title: 'Subscriptions and trials',
    paragraphs: [
      'Choose a monthly plan on the Practice plans page, then review the plan, total in GBP, payment details, and billing date in Stripe Checkout before confirming. If you pay without a trial, Stripe charges for the first month when you confirm. Subscription access begins when Stripe confirms checkout.',
      'An eligible customer can start one three-day trial. A payment card is required. Unless you cancel before the trial ends, Stripe charges the chosen monthly price at the end of the trial. Paid subscriptions renew monthly until you cancel. There is no commitment beyond the current billing period.',
      'Starter includes 15 scored questions a day and Plus includes 30. Allowances reset at midnight UTC. Unlimited includes unlimited practice questions and stations, with AI feedback subject to shared scoring capacity.',
    ],
  },
  {
    title: 'Cancel your subscription',
    paragraphs: [
      'From Practice plans, select Manage subscription to open the Stripe billing portal. Cancel before the next billing date to stop renewal, or before the trial ends to avoid the first monthly charge. The portal shows when your access ends. If you cannot use the portal, email interviewstation.admin@gmail.com for help.',
      'If you have a statutory right to cancel within 14 days of entering into the contract, you can exercise it by emailing interviewstation.admin@gmail.com. You can write “I cancel my Interview Station subscription” and include your name, account email, and the date you subscribed. Cancelling future renewals in the portal does not affect your statutory rights.',
      'Closing your Interview Station account is a separate action. Cancel your subscription through the portal or contact support before closing the account.',
    ],
  },
  {
    title: 'Access and account security',
    paragraphs: [
      'Use your own account. Confirm your email, keep your password private, sign out on shared devices, and notify the founding team if you believe someone else has accessed your account.',
      'Registration and invitations create ordinary practice accounts. They do not grant administration access or access to an administrator-only model comparison. Registration needs an email address and a chosen password; your date of birth is not requested.',
      'The founding team may suspend access to protect the preview, investigate misuse, contain a security issue, or end the testing period.',
    ],
  },
  {
    title: 'Acceptable use',
    paragraphs: ['Use the service for your own interview practice. Feedback about your experience is welcome.'],
    points: [
      'Use synthetic examples. Do not enter real patient information, confidential workplace information, or another person’s sensitive data.',
      'Do not share access, scrape content, bypass authorization, disrupt the service, or run security testing unless the founding team has agreed the exact scope.',
      'Do not upload content you do not have permission to use. Question authors remain responsible for the accuracy, originality, and rights status of material they submit.',
    ],
  },
  {
    title: 'Medical and admissions disclaimer',
    paragraphs: [
      'Interview Station is a formative practice tool. It does not provide medical advice, clinical supervision, professional certification, or a prediction or guarantee of admission.',
      'AI-generated scores and feedback may be incomplete or wrong. Check important clinical, ethical, legal, and admissions information against authoritative sources and qualified human guidance. Do not use the preview to make decisions about a real patient.',
    ],
  },
  {
    title: 'AI scoring and preview content',
    paragraphs: [
      'When scoring is enabled, the selected prompt and the answer you submit are sent through the Interview Station server to the configured AI provider. The server validates the response, but automation cannot make the feedback fully reliable. The main app and administrator-only model comparison use the same account and practice-data backend.',
      'Five-level feedback retains scores, per-criterion justifications, and supporting answer excerpts of up to 300 characters per criterion. The full MMI transcript is deleted after successful scoring and within 24 hours when unresolved; the retained excerpts may include a complete short answer. See the Privacy Notice for browser speech, AI processing, and how long your practice history is kept.',
      'The beta interface, authored question bank, scoring format, and related materials belong to their respective rights holders. Your account does not grant a right to copy, redistribute, resell, or publicly publish them.',
    ],
  },
  {
    title: 'Availability and changes',
    paragraphs: [
      'This is an unfinished preview supplied without a service-level commitment. Features may be unavailable, reset, changed, or withdrawn. The team will use reasonable care but cannot promise uninterrupted operation or preservation of every preview record.',
      'To the extent permitted by applicable law, the founding team is not responsible for indirect loss arising from reliance on automated feedback or temporary preview unavailability. Nothing in these terms excludes a responsibility that cannot lawfully be excluded.',
    ],
  },
  {
    title: 'Ending access and raising concerns',
    paragraphs: [
      'You may stop using the service at any time and ask the founding team to close your account or address a data request. These beta terms may be updated when the scope or data handling changes; material changes will be explained in the app or through the working contact channel.',
    ],
  },
];

export default function TermsScreen() {
  return (
    <LegalDocument
      code="TERMS / 02"
      title="Terms of use"
      effectiveDate="7 December 2026"
      sections={SECTIONS}
    />
  );
}
