// Release verification checks the same encoded settings that the application consumes.
const developmentSettings = {
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL!,
  supabaseKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!,
  profile: process.env.EXPO_PUBLIC_AI_MODEL_PROFILE,
  billingEnabled: process.env.EXPO_PUBLIC_BILLING_ENABLED,
  registrationEnabled: process.env.EXPO_PUBLIC_REGISTRATION_ENABLED,
  captchaEnabled: process.env.EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED,
  siteKey: process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY,
};
const encoded = process.env.EXPO_PUBLIC_MMI_WEB_CONFIG;
export const publicConfig: Readonly<typeof developmentSettings> =
  encoded ? JSON.parse(decodeURIComponent(encoded)) : developmentSettings;
