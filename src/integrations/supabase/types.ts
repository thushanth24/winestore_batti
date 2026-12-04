// Placeholder Supabase schema types. This intentionally resolves to `any` so
// the app compiles without a generated schema. Regenerate the real, fully
// typed schema with the Supabase CLI when you want end-to-end query typing:
//
//   npx supabase gen types typescript --project-id qrgtzbadppneiutjmotb > src/integrations/supabase/types.ts
//
// (redirect only the command's stdout — the previous version of this file had
// an npm install prompt captured into it by mistake.)

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Database = any;
