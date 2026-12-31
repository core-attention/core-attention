/**
 * Tests for @core-attention/retriever-hybrid against a real local
 * OpenAI-compatible /v1/embeddings server on an ephemeral loopback port.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, test } from 'node:test'

import {
	HybridRetriever,
	OpenAIEmbeddingClient,
	createHybridRetrieverFactory,
	dotProduct,
	fuseReciprocalRank,
	normalizeEmbeddingsUrl,
} from '../dist/index.js'

// Deterministic bag-of-concepts embedding so non-overlapping vocabulary can
// land on the same semantic direction.
const CONCEPTS = [
	['timeout', 'latency', 'limit', 'ms', 'slow', 'delay', 'deadline'],
	['retry', 'backoff', 'attempt', 'resend'],
	['auth', 'token', 'login', 'credential', 'secret'],
	['database', 'postgres', 'sql', 'query', 'schema'],
]

function fakeEmbedding(text) {
	const lowered = String(text).toLowerCase()
	// Same-length vectors for every input; a small shared baseline keeps
	// concept-less text non-zero.
	const vec = CONCEPTS.map((words) => words.filter((w) => lowered.includes(w)).length)
	vec.push(0.05)
	return vec
}

const servers = []

async function startServer(handler) {
	const requests = []
	const server = createServer((req, res) => {
		let body = ''
		req.on('data', (chunk) => (body += chunk))
		req.on('end', () => {
			const parsed = body ? JSON.parse(body) : undefined
			requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsed })
			handler({ req, res, body: parsed, requestCount: requests.length })
		})
	})
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
	servers.push(server)
	const { port } = server.address()
	return { baseURL: `http://127.0.0.1:${port}/v1`, requests, server }
}

function sendEmbeddings(res, inputs) {
	const data = inputs.map((text, index) => ({ index, embedding: fakeEmbedding(text) }))
	res.writeHead(200, { 'content-type': 'application/json' })
	res.end(JSON.stringify({ data }))
}

after(() => {
	for (const server of servers) server.close()
})

test('normalizeEmbeddingsUrl handles /v1, /v1/, /v1/embeddings, and rejects empty', () => {
	assert.equal(normalizeEmbeddingsUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1/embeddings')
	assert.equal(normalizeEmbeddingsUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1/embeddings')
	assert.equal(normalizeEmbeddingsUrl('  http://127.0.0.1:11434/v1/embeddings/  '), 'http://127.0.0.1:11434/v1/embeddings')
	assert.equal(normalizeEmbeddingsUrl('http://host/v1/embeddings'), 'http://host/v1/embeddings')
	assert.throws(() => normalizeEmbeddingsUrl('   '))
	assert.throws(() => normalizeEmbeddingsUrl(''))
})

test('keyless server receives no authorization header; keyed sends Bearer and never leaks', async () => {
	const { baseURL, requests } = await startServer(({ res, body }) => sendEmbeddings(res, body.input))

	const keylessClient = new OpenAIEmbeddingClient({ baseURL, model: 'm' })
	const keylessVectors = await keylessClient.embed(['hello'])
	assert.equal(keylessVectors.length, 1)
	assert.equal(requests[0].url, '/v1/embeddings')
	assert.equal(requests[0].headers.authorization, undefined)

	// Inline apiKey resolved by HybridRetriever.
	const secret = 'sk-super-secret-token-123'
	await new HybridRetriever({
		embedding: { baseURL, model: 'm', apiKey: secret },
	}).search('hello')
	assert.equal(requests[1].headers.authorization, `Bearer ${secret}`)

	// apiKeyEnv resolved from injected env.
	const envRetriever = new HybridRetriever({
		embedding: { baseURL, model: 'm', apiKeyEnv: 'MY_EMBED_KEY' },
		env: { MY_EMBED_KEY: secret },
	})
	envRetriever.add('a', 'hello')
	await envRetriever.search('hello')
	assert.equal(requests[2].headers.authorization, `Bearer ${secret}`)

	// A server that echoes the authorization header in its error must not leak it.
	const failing = await startServer(({ req, res }) => {
		res.writeHead(401, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ error: `bad key ${req.headers.authorization}` }))
	})
	const warnings = []
	const retriever = new HybridRetriever({
		embedding: { baseURL: failing.baseURL, model: 'm', apiKey: secret },
		onWarn: (msg) => warnings.push(msg),
	})
	retriever.add('d1', 'alpha beta')
	const results = await retriever.search('alpha', 5)
	assert.equal(results[0].id, 'd1')
	assert.equal(warnings.length, 1)
	assert.ok(!warnings[0].includes(secret), 'warning must not leak apiKey')
	assert.ok(!warnings[0].includes('sk-super'), 'warning must not leak token fragment')

	const directClient = new OpenAIEmbeddingClient({ baseURL: failing.baseURL, model: 'm', apiKey: secret })
	await assert.rejects(
		() => directClient.embed(['x']),
		(err) => {
			assert.ok(err.message.includes('401'))
			assert.ok(!err.message.includes(secret), 'error must not leak apiKey')
			return true
		},
	)
})

test('lazy batching: 5 docs batch on search and RRF-fuse cleanly', async () => {
	const { baseURL, requests } = await startServer(({ res, body }) => sendEmbeddings(res, body.input))
	const retriever = new HybridRetriever({
		embedding: { baseURL, model: 'm', vectorWeight: 0.6 },
		batchSize: 16,
	})
	retriever.add('d1', 'database schema migration')
	retriever.add('d2', 'retry backoff attempt')
	retriever.add('d3', 'latency limit 850ms')
	retriever.add('d4', 'auth credential login')
	retriever.add('d5', 'timeout policy discussion')
	// No HTTP fired until search().
	assert.equal(requests.length, 0)

	const matches = await retriever.search('latency limit', 5)
	assert.equal(requests.length, 2, 'one batch for docs + one for query')
	assert.equal(requests[0].body.input.length, 5, 'all 5 docs embedded in one batch')
	assert.deepEqual(requests[1].body.input, ['latency limit'])
	assert.equal(matches.length, 5)
	assert.equal(matches[0].id, 'd3', 'BM25 + vector agree on d3')
	for (let i = 1; i < matches.length; i += 1) assert.ok(matches[i - 1].score >= matches[i].score)
})

test('semantic retrieval wins on non-overlapping vocabulary; identifiers rank via BM25', async () => {
	const { baseURL } = await startServer(({ res, body }) => sendEmbeddings(res, body.input))
	const retriever = new HybridRetriever({
		embedding: { baseURL, model: 'm', vectorWeight: 0.7 },
		batchSize: 16,
	})
	retriever.add('doc-a', 'latency limit 850ms')
	retriever.add('doc-b', 'postgres schema migration plan')
	retriever.add('doc-c', 'ERR_AUTH_42 token rotation weirdness')
	retriever.add('doc-d', 'weekly sync notes')

	// Query "timeout policy" shares no tokens with "latency limit 850ms".
	const semantic = await retriever.search('timeout policy', 5)
	assert.ok(semantic.length > 0)
	assert.equal(semantic[0].id, 'doc-a', 'semantic vector leg surfaces doc-a despite zero BM25 hits')

	// Exact identifier query ranks the exact identifier doc first via BM25+vector fusion.
	const exact = await retriever.search('ERR_AUTH_42', 5)
	assert.equal(exact[0].id, 'doc-c')
})

test('fail-open degradation on HTTP 500, 401, malformed JSON, and timeout', async () => {
	const handlers = [
		({ res }) => {
			res.writeHead(500, { 'content-type': 'application/json' })
			res.end('{"error":"boom"}')
		},
		({ res }) => {
			res.writeHead(401, { 'content-type': 'application/json' })
			res.end('{"error":"unauthorized"}')
		},
		({ res }) => {
			res.writeHead(200, { 'content-type': 'application/json' })
			res.end('{not valid json')
		},
		({ res }) => {
			// Never respond -> client times out.
			setTimeout(() => res.end('{}'), 2000)
		},
	]

	for (const handler of handlers) {
		const { baseURL } = await startServer(handler)
		const warnings = []
		const retriever = new HybridRetriever({
			embedding: { baseURL, model: 'm', timeoutMs: 100 },
			onWarn: (msg) => warnings.push(msg),
			now: () => 0,
		})
		retriever.add('d1', 'alpha beta gamma')
		retriever.add('d2', 'delta epsilon')
		const matches = await retriever.search('alpha', 5)
		assert.equal(matches[0].id, 'd1')
		assert.ok(matches[0].score > 0)
		assert.equal(warnings.length, 1)
		retriever.dispose()
	}
})

test('circuit breaker skips HTTP during cooldown and recovers after it', async () => {
	let mode = 'fail'
	const { baseURL, requests } = await startServer(({ res, body }) => {
		if (mode === 'fail') {
			res.writeHead(500, { 'content-type': 'application/json' })
			res.end('{"error":"down"}')
		} else {
			sendEmbeddings(res, body.input)
		}
	})

	let clock = 1000
	const warnings = []
	const retriever = new HybridRetriever({
		embedding: { baseURL, model: 'm' },
		maxConsecutiveFailures: 2,
		cooldownMs: 30000,
		now: () => clock,
		onWarn: (msg) => warnings.push(msg),
	})
	retriever.add('d1', 'alpha beta')
	retriever.add('d2', 'gamma delta')

	// Failure 1 -> still allowed to try.
	await retriever.search('alpha')
	assert.equal(requests.length, 1)
	// Failure 2 -> opens circuit until clock + 30000.
	await retriever.search('alpha')
	assert.equal(requests.length, 2)

	// Within cooldown: no HTTP at all, BM25 fallback still works.
	clock = 1000 + 10000
	const during = await retriever.search('gamma')
	assert.equal(requests.length, 2, 'circuit open: no HTTP request during cooldown')
	assert.equal(during[0].id, 'd2')

	// Still within cooldown right before expiry.
	clock = 1000 + 30000 - 1
	await retriever.search('gamma')
	assert.equal(requests.length, 2)

	// Past cooldown: probe again and recover.
	mode = 'ok'
	clock = 1000 + 30001
	const recovered = await retriever.search('alpha', 5)
	assert.ok(requests.length >= 3, 'circuit closed: probes HTTP after cooldown')
	assert.equal(recovered[0].id, 'd1')
	assert.ok(recovered.length >= 2, 'vector leg active again after recovery')
})

test('dispose clears vectors and pending queue and aborts in-flight work', async () => {
	const { baseURL } = await startServer(({ res, body }) => sendEmbeddings(res, body.input))
	const retriever = new HybridRetriever({ embedding: { baseURL, model: 'm' } })
	retriever.add('d1', 'alpha beta')
	await retriever.search('alpha')
	assert.equal(retriever.vectorCount, 1)
	assert.equal(retriever.pendingCount, 0)

	retriever.add('d2', 'gamma delta')
	assert.equal(retriever.pendingCount, 1)
	retriever.dispose()
	assert.equal(retriever.vectorCount, 0)
	assert.equal(retriever.pendingCount, 0)

	// After dispose, search still never throws (fail-open BM25).
	const matches = await retriever.search('alpha')
	assert.equal(matches[0].id, 'd1')
})

test('fuseReciprocalRank and dotProduct basics plus factory', () => {
	const fused = fuseReciprocalRank({ bm25Ranks: ['a', 'b'], vectorRanks: ['b', 'c'] })
	assert.equal(fused[0].id, 'b')
	const ids = fused.map((m) => m.id)
	assert.deepEqual(new Set(ids), new Set(['a', 'b', 'c']))
	// Weight clamping to [0, 1]: vectorWeight 5 clamps to 1, bm25Weight 0.
	const extreme = fuseReciprocalRank({ bm25Ranks: ['a'], vectorRanks: ['b'], vectorWeight: 5 })
	assert.equal(extreme[0].id, 'b')
	assert.equal(extreme.find((m) => m.id === 'a'), undefined, 'zero-weight BM25 leg is dropped')
	assert.equal(extreme[0].score, 1 / 61)
	assert.equal(dotProduct(new Float32Array([1, 0]), new Float32Array([1, 0, 0])), 0)

	const factory = createHybridRetrieverFactory({
		embedding: { baseURL: 'http://127.0.0.1:1/v1', model: 'm' },
	})
	const r1 = factory()
	const r2 = factory()
	assert.ok(r1 instanceof HybridRetriever)
	assert.notEqual(r1, r2)
	r1.dispose()
})

test('length-bucketed padded-budget batching packs small docs and isolates large docs without clipping', async () => {
	const { baseURL, requests } = await startServer(({ res, body }) => sendEmbeddings(res, body.input))
	const retriever = new HybridRetriever({
		embedding: { baseURL, model: 'm' },
		batchSize: 8,
		maxBatchChars: 1000,
		maxInputChars: 16000,
	})
	retriever.add('big1', 'timeout ' + 'x'.repeat(1200))
	retriever.add('small1', 'retry backoff')
	retriever.add('big2', 'latency ' + 'y'.repeat(1200))
	retriever.add('small2', 'auth token')

	await retriever.search('timeout', 4)
	// Sorted by length: [small1, small2] pack together (2*13 <= 1000); big1 solo (1208); big2 solo (1208); query -> req 4.
	assert.equal(requests.length, 4)
	assert.equal(requests[0].body.input.length, 2, 'small docs sort and pack into one tight batch')
	assert.equal(requests[1].body.input.length, 1, 'large doc runs solo without padding small docs')
	assert.equal(requests[1].body.input[0].length, 1208, 'large doc is not clipped below maxInputChars')
	assert.equal(requests[2].body.input.length, 1)
	assert.deepEqual(requests[3].body.input, ['timeout'])
	retriever.dispose()
})

test('single-flight flush prevents duplicate doc embedding on concurrent search() calls', async () => {
	const { baseURL, requests } = await startServer(({ res, body }) => {
		// Small delay so concurrent search() calls overlap during the initial flush.
		setTimeout(() => sendEmbeddings(res, body.input), 25)
	})
	const retriever = new HybridRetriever({
		embedding: { baseURL, model: 'm' },
		batchSize: 8,
	})
	retriever.add('d1', 'latency limit 850ms')
	retriever.add('d2', 'postgres schema migration')
	retriever.add('d3', 'retry backoff policy')

	const [r1, r2, r3] = await Promise.all([
		retriever.search('timeout delay', 3),
		retriever.search('database sql', 3),
		retriever.search('resend attempt', 3),
	])
	assert.equal(r1[0].id, 'd1')
	assert.equal(r2[0].id, 'd2')
	assert.equal(r3[0].id, 'd3')
	// 1 shared doc batch + 3 query vectors = 4 total HTTP calls (NOT 3 doc batches + 3 queries = 6).
	const docBatches = requests.filter((r) => r.body.input.length === 3)
	assert.equal(docBatches.length, 1, 'pending docs must be embedded exactly once across concurrent searches')
	assert.equal(requests.length, 4)
	retriever.dispose()
})

test('onDebug reports secret-free embedding batch/query events and failure codes', async () => {
	const { baseURL, requests } = await startServer(({ res, body }) => sendEmbeddings(res, body.input))
	const secret = 'sk-debug-secret-token-999'
	const events = []
	const retriever = new HybridRetriever({
		embedding: { baseURL, model: 'm', apiKey: secret },
		batchSize: 16,
		onDebug: (event) => events.push(event),
	})
	retriever.add('d1', 'latency timeout discussion')
	retriever.add('d2', 'database schema migration')
	const matches = await retriever.search('latency', 5)
	assert.ok(matches.length >= 1)
	assert.equal(requests.length, 2)

	const batch = events.find((event) => event.kind === 'embedding' && event.phase === 'batch' && event.ok)
	const query = events.find((event) => event.kind === 'embedding' && event.phase === 'query' && event.ok)
	assert.ok(batch)
	assert.equal(batch.inputs, 2)
	assert.equal(batch.dimensions, 5)
	assert.equal(typeof batch.latencyMs, 'number')
	assert.ok(batch.latencyMs >= 0)
	assert.ok(query)
	assert.equal(query.inputs, 1)
	assert.equal(typeof query.dimensions, 'number')
	assert.equal(JSON.stringify(events).includes(secret), false, 'debug events never include the API key')

	// Server echoing the authorization header in a 401 produces a classified, redacted failure event.
	const failing = await startServer(({ req, res }) => {
		res.writeHead(401, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ error: `unauthorized ${req.headers.authorization}` }))
	})
	const failedEvents = []
	const failingRetriever = new HybridRetriever({
		embedding: { baseURL: failing.baseURL, model: 'm', apiKey: secret },
		onDebug: (event) => failedEvents.push(event),
		onWarn: () => {},
	})
	failingRetriever.add('d1', 'alpha beta')
	await failingRetriever.search('alpha')
	assert.ok(failedEvents.length >= 1)
	assert.equal(failedEvents[0].ok, false)
	assert.equal(failedEvents[0].errorCode, 'unauthorized')
	assert.equal(JSON.stringify(failedEvents).includes(secret), false)
	assert.equal(JSON.stringify(failedEvents).includes('sk-debug'), false)

	// A debug observer throwing must not affect retrieval.
	const throwing = new HybridRetriever({
		embedding: { baseURL, model: 'm' },
		onDebug: () => {
			throw new Error('observer boom')
		},
	})
	throwing.add('d1', 'latency timeout discussion')
	const stillWorks = await throwing.search('latency', 5)
	assert.ok(stillWorks.length >= 1)
})
