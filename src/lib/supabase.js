import { createClient } from '@supabase/supabase-js';

const supabaseUrl =
  import.meta.env.VITE_SUPABASE_URL || 'https://pasfhaeipxmtzetkdgrm.supabase.co';
const supabaseAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  'sb_publishable_rvjADe1m2tachGob68DPYg_acGH2MyU';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);