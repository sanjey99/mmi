import { publicConfig } from './publicConfig';
import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import { sessionOptions } from './authStorage';

const supabaseUrl = publicConfig.supabaseUrl;
const supabaseAnonKey = publicConfig.supabaseKey;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    ...sessionOptions(supabaseUrl),
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
