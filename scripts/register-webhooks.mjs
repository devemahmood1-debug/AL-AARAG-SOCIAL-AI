const baseUrl = process.env.WORKER_URL;
const adminToken = process.env.ADMIN_TOKEN;
if (!baseUrl || !adminToken) {
  console.error('Set WORKER_URL and ADMIN_TOKEN before running this script.');
  process.exit(1);
}
const response = await fetch(`${baseUrl.replace(/\/$/, '')}/admin/register-webhooks`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${adminToken}` }
});
const body = await response.json().catch(() => ({}));
if (!response.ok || !body.ok) {
  console.error(body);
  process.exit(1);
}
console.log(JSON.stringify(body, null, 2));
