const { test, beforeEach } = require('node:test')
const assert = require('node:assert')
const path = require('path')

// Fake axios: login returns a new key each time, the server accepts only `validKey`
let logins, validKey, requests
const fakeAxios = async (config) => {
	const fields = {}
	const body = config.data.getBuffer().toString()
	for (const m of body.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)/g))
		fields[m[1]] = m[2]
	const endpoint = config.url.split('/').pop()
	requests.push(endpoint)
	if (endpoint === 'getSecretKey.php') {
		logins++
		return { data: { access_token: `key${logins}` } }
	}
	if (fields.secretKey !== validKey)
		return { data: { Error: 'authentication failed' } }
	return { data: { Power: 'OFF', Temperature: 44 } }
}
require.cache[require.resolve('axios')] = { id: 'axios', filename: 'axios', loaded: true, exports: fakeAxios }

const loadApi = () => {
	delete require.cache[path.resolve(__dirname, '../dolphin/api.js')]
	const log = () => {}
	log.easyDebug = () => {}
	log.error = () => {}
	return require('../dolphin/api')({ log, email: 'a@b.c', password: 'pw' })
}

beforeEach(() => { logins = 0; requests = []; validKey = 'key1' })

test('works normally with one login', async () => {
	const api = loadApi()
	assert.deepStrictEqual(await api.getState('SER'), { Power: 'OFF', Temperature: 44 })
	await api.getState('SER')
	assert.strictEqual(logins, 1)
})

test('logs in again and retries when the saved key is rejected', async () => {
	const api = loadApi()
	await api.getState('SER')
	validKey = 'key2' // server invalidated key1 (like the 2026-12-02 Dolphin outage)
	assert.deepStrictEqual(await api.getState('SER'), { Power: 'OFF', Temperature: 44 })
	assert.strictEqual(logins, 2)
})

test('commands also recover after a rejected key', async () => {
	const api = loadApi()
	await api.getState('SER')
	validKey = 'key2'
	await api.setFixedTemperature('SER', 50)
	assert.strictEqual(logins, 2)
})

test('retries only once per request when the server keeps refusing', async () => {
	const api = loadApi()
	validKey = 'never'
	await assert.rejects(api.getState('SER'), /authentication failed/)
	assert.strictEqual(logins, 2)
})
