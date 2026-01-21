
const { z } = require('zod');

try {
  console.log('z.email is type:', typeof z.email);
  if (typeof z.email === 'function') {
    const s = z.email();
    console.log('z.email() created schema:', s._def.typeName);
  }
} catch (e) {
  console.error('Error with z.email:', e.message);
}

try {
  const s = z.string().email();
  console.log('z.string().email() works:', s._def.typeName);
} catch (e) {
  console.error('Error with z.string().email():', e.message);
}
