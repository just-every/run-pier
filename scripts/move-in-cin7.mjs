import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { basename, resolve } from 'node:path';

export async function cin7Input(manifestUrl) {
  const { files, controls, ...details } = JSON.parse(await readFile(manifestUrl, 'utf8'));
  const metadata = ['namespace', 'sourceVersion', 'exportedAt', 'cutoffTimezone', 'mappingRevision', 'filters'];
  if (Object.keys(details).some(key => !metadata.includes(key) || typeof details[key] !== 'string'))
    throw new Error('Unknown or invalid manifest metadata. Include only the documented source fields.');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const readExport = async name => {
    if (typeof name !== 'string' || basename(name) !== name || !/^[^:%?#\\/]+\.(json|csv)$/.test(name))
      throw new Error('List export filenames beside the manifest.');
    return decoder.decode(await readFile(new URL(encodeURIComponent(name), manifestUrl)));
  };
  return {
    ...details, provider: 'cin7-core', sourceFormat: 'cin7-core-api-v2', currency: 'USD',
    files: await Promise.all(files.map(async ({ name, endpoint }) => ({
      name, endpoint, json: await readExport(name),
    }))),
    controls: { name: controls, csv: await readExport(controls) },
  };
}

function commandId(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

export function stageCin7(command, input) {
  return command('import.stage', input, { commandId: commandId(['cin7-stage', input]) });
}

export async function applyCin7(command, batchId, version, reason, progress = () => {}) {
  let batch = { id: batchId, version };
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
    const payload = { batchId, version: batch.version, stage, reason };
    batch = await command('import.review', payload, { commandId: commandId(['cin7-review', payload]) });
    progress(stage);
  }
  const payload = { batchId, version: batch.version };
  return command('import.commit', payload, { commandId: commandId(['cin7-commit', payload]) });
}

function receipt(batch) {
  return {
    batchId: batch.id, version: batch.version, status: batch.status,
    counts: batch.moveIn.counts, excluded: batch.moveIn.excluded,
    retainedFields: batch.moveIn.retainedFields,
    sourceGaps: batch.moveIn.sourceGaps,
    errors: batch.errors.map(({ code, message, kind, location, sourceId }) => ({ code, message, kind, location, sourceId })),
  };
}

async function main() {
  const [mode, origin, cookieFile, input, version, reason] = process.argv.slice(2);
  if (!cookieFile || !input || !['preview', 'apply'].includes(mode) ||
      (mode === 'apply' && (!/^\d+$/.test(version ?? '') || !reason))) {
    throw new Error('Use preview ORIGIN COOKIE_FILE MANIFEST, or apply ORIGIN COOKIE_FILE BATCH_ID VERSION OWNER_REVIEW_REASON.');
  }
  const url = new URL(origin);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)))
    throw new Error('Use a Pier HTTPS origin or a local loopback HTTP origin.');
  const base = url.origin, cookie = (await readFile(cookieFile, 'utf8')).trim();
  const command = async (type, payload, { commandId }) => {
    const response = await fetch(base + '/api/pier/commands', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { cookie, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ commandId, type, payload }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(`${type} returned HTTP ${response.status} (${result.error?.code ?? 'UNKNOWN'}).`);
    return result.result;
  };
  const started = performance.now();
  const batch = mode === 'preview'
    ? await stageCin7(command, await cin7Input(pathToFileURL(resolve(input))))
    : await applyCin7(command, input, Number(version), reason, stage => console.error(stage));
  console.log(JSON.stringify({ ...receipt(batch), elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(3)) }, null, 2));
  if (batch.errors.length) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
