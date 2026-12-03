import 'dotenv/config';
import express from 'express';
import { router } from './app.js';

const app = express();
const proxyHops = Number(process.env.INQUIRY_PROXY_HOPS);
if (Number.isSafeInteger(proxyHops) && proxyHops > 0) app.set('trust proxy', proxyHops);
app.disable('x-powered-by');
app.use(router);

const port = Number(process.env.PORT ?? 3000);
app.listen(port, '127.0.0.1', () => {
  console.log(`Local preview: http://localhost:${port}`);
});
