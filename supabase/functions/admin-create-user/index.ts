import { createClient } from 'npm:@supabase/supabase-js@2';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = request.headers.get('Authorization');
  if (!url || !anonKey || !serviceKey) return reply({ error: 'Service is not configured' }, 500);
  if (!authorization?.startsWith('Bearer ')) return reply({ error: 'Authentication required' }, 401);

  let body: { email?: unknown; password?: unknown; full_name?: unknown; role?: unknown };
  try { body = await request.json(); } catch { return reply({ error: 'Invalid request' }, 400); }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
  const role = body.role;
  if (!email || !fullName || (role !== 'staff' && password.length < 8) || !['staff', 'manager', 'admin'].includes(String(role))) {
    return reply({ error: 'Valid email, name and role are required; management passwords need at least 8 characters' }, 400);
  }

  const actorClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const token = authorization.slice(7);
  const { data: actorAuth, error: actorError } = await actorClient.auth.getUser(token);
  if (actorError || !actorAuth.user) return reply({ error: 'Invalid session' }, 401);
  const { data: actor, error: profileError } = await actorClient.from('profiles')
    .select('role,is_active').eq('id', actorAuth.user.id).single();
  const managerCreatingStaff = actor?.role === 'manager' && role === 'staff';
  if (profileError || !actor?.is_active ||
      (actor.role !== 'super_admin' && actor.role !== 'admin' && !managerCreatingStaff) ||
      (actor.role === 'admin' && role === 'admin')) {
    return reply({ error: 'Not authorized to create this account' }, 403);
  }

  const serviceClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const internalPassword = role === 'staff'
    ? `${crypto.randomUUID()}${crypto.randomUUID()}Aa1!`
    : password;
  const { data: created, error: createError } = await serviceClient.auth.admin.createUser({
    email, password: internalPassword, email_confirm: true, user_metadata: { full_name: fullName },
    ...(managerCreatingStaff ? { app_metadata: { staff_created_by: actorAuth.user.id } } : {}),
  });
  if (createError || !created.user) return reply({ error: createError?.message || 'Account creation failed' }, 400);

  const finalization = { p_target_id: created.user.id, p_action: 'create', p_full_name: fullName };
  const { error: finalizeError } = managerCreatingStaff
    ? await actorClient.rpc('manager_manage_staff_account', finalization)
    : await actorClient.rpc('manage_user_account', { ...finalization, p_role: role });
  if (finalizeError) {
    const { error: cleanupError } = await serviceClient.auth.admin.deleteUser(created.user.id);
    if (cleanupError) console.error('Inactive account cleanup failed', cleanupError);
    console.error('Account finalization failed', finalizeError);
    return reply({ error: 'Account creation could not be finalized' }, 403);
  }
  return reply({ id: created.user.id }, 201);
});
