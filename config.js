// Where Groups lives: the Pathletics project on Supabase. Both values are meant to be public: the
// publishable key can only do what the rules in supabase/migrations allow. Never put a secret key here.
// Empty: Groups is switched off, and the app is exactly what it was before Groups.
export const SUPABASE_URL = "https://wdmfmigipckgzfjamdje.supabase.co";
export const SUPABASE_KEY = "sb_publishable_ZBbDCcNyyAs0IFYvrTgWyw_klzIKuax";

// Following, finding people, public posts and groups; off since 27 Dec, private coaching comes first.
export const SOCIAL = false;
