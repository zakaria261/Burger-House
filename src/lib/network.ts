/** Address seen by the platform (Vercel sets x-real-ip itself; clients cannot forge it there). */
export function clientIp(request: Request) {
  return (
    request.headers.get('x-real-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    ''
  );
}
const ipv4 = (ip: string) => {
  const parts = ip.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null;
  return parts.reduce((a, p) => a * 256 + Number(p), 0);
};
/** Optional extra rule (TERMINAL_ALLOWED_IPS): exact addresses or IPv4 ranges. Empty = no rule. */
export function ipAllowed(ip: string, rules = process.env.TERMINAL_ALLOWED_IPS ?? '') {
  const list = rules
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
  if (!list.length) return true;
  const address = ip.replace(/^::ffff:/i, '');
  return list.some((rule) => {
    const [base, bits] = rule.split('/');
    if (bits === undefined) return base.toLowerCase() === address.toLowerCase();
    const [a, b, n] = [ipv4(address), ipv4(base), Number(bits)];
    if (a === null || b === null || !Number.isInteger(n) || n < 0 || n > 32) return false;
    const size = 2 ** (32 - n);
    return Math.floor(a / size) === Math.floor(b / size);
  });
}
