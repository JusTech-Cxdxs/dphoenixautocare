#!/usr/bin/env node
/**
 * A TCP proxy in front of Postgres that holds every chunk for a fixed time in each direction, to show what the
 * live site's database round trips do (Vercel in one place, Supabase in another). Measuring only: never in the app.
 *
 *   node scripts/perf/latency-proxy.mjs <listen port> <postgres host:port> <ms per direction>
 *   e.g. node scripts/perf/latency-proxy.mjs 5499 localhost:5432 10     (about 20 ms per query round trip)
 */
import net from 'node:net';

const [listen = '5499', target = 'localhost:5432', delayArg = '10'] = process.argv.slice(2);
const [host, port] = target.split(':');
const delay = Number(delayArg);

/** Pass chunks from `from` to `to`, each `delay` ms after it arrived, in order (a burst is late once, not once per chunk). */
function pipeLate(from, to) {
  const queue = [];
  let timer = null;
  const drain = () => {
    timer = null;
    const now = Date.now();
    while (queue.length && queue[0].at <= now) {
      const item = queue.shift();
      if (item.end) to.end();
      else if (!to.destroyed) to.write(item.chunk);
    }
    if (queue.length) timer = setTimeout(drain, Math.max(0, queue[0].at - now));
  };
  const push = (item) => {
    queue.push(item);
    if (!timer) timer = setTimeout(drain, Math.max(0, queue[0].at - Date.now()));
  };
  from.on('data', (chunk) => push({ chunk, at: Date.now() + delay }));
  from.on('end', () => push({ end: true, at: Date.now() + delay }));
  from.on('error', () => to.destroy());
}

net
  .createServer((client) => {
    const server = net.connect(Number(port), host);
    pipeLate(client, server);
    pipeLate(server, client);
    server.on('close', () => client.destroy());
    client.on('close', () => server.destroy());
  })
  .listen(Number(listen), () => console.log(`latency proxy :${listen} -> ${target}, ${delay} ms each way`));
