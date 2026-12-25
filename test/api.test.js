const { test, beforeEach } = require('node:test')
const assert = require('node:assert')
const path = require('path')

// Fake axios: login returns a new key each time, the server accepts only `validKey`.
// Like Dolphin's HA/V1 API, the login answers with the key itself as plain text.
const makeKey = (n) => `key${n}`.padEnd(30, '-')
let logins, v2Logins, validKey, requests, sent
const fakeAxios = async (config) => {
	const fields = {}
	const body = config.data.getBuffer().toString()
	for (const m of body.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)/g))
		fields[m[1]] = m[2]
	const endpoint = config.url.split('/').pop()
	requests.push(config.url.split('.com/')[1])
	sent.push(fields)
	if (endpoint === 'getSecretKey.php') {
		v2Logins++
		return { data: { access_token: 'v2key' } }
	}
	if (endpoint === 'getAPIkey.php') {
		logins++
		return { data: fields.password === 'pw' ? makeKey(logins) : 'failed' }
	}
	if (config.url.includes('/V2/'))
		return { data: fields.secretKey === 'v2key' ? { totalShowers: 2 } : { Error: 'authentication failed' } }
	if (fields.API_Key !== validKey)
		return { data: { Error: 'Authentication failure' } }
	return { data: { Power: 'OFF', Temperature: 44 } }
}
require.cache[require.resolve('axios')] = { id: 'axios', filename: 'axios', loaded: true, exports: fakeAxios }

const loadApi = (password = 'pw') => {
	delete require.cache[path.resolve(__dirname, '../dolphin/api.js')]
	const log = () => {}
	log.easyDebug = () => {}
	log.error = () => {}
	return require('../dolphin/api')({ log, email: 'a@b.c', password })
}

beforeEach(() => { logins = 0; v2Logins = 0; requests = []; sent = []; validKey = makeKey(1) })

test('works normally with one login', async () => {
	const api = loadApi()
	assert.deepStrictEqual(await api.getState('SER'), { Power: 'OFF', Temperature: 44 })
	await api.getState('SER')
	assert.strictEqual(logins, 1)
})

test('logs in again and retries when the saved key is rejected', async () => {
	const api = loadApi()
	await api.getState('SER')
	validKey = makeKey(2) // server invalidated key1 (like the 2026-12-02 Dolphin outage)
	assert.deepStrictEqual(await api.getState('SER'), { Power: 'OFF', Temperature: 44 })
	assert.strictEqual(logins, 2)
})

test('commands also recover after a rejected key', async () => {
	const api = loadApi()
	await api.getState('SER')
	validKey = makeKey(2)
	await api.setFixedTemperature('SER', 50)
	assert.strictEqual(logins, 2)
})

test('retries only once per request when the server keeps refusing', async () => {
	const api = loadApi()
	validKey = 'never'
	await assert.rejects(api.getState('SER'), /Authentication failure/)
	assert.strictEqual(logins, 2)
})

test('state and commands use HA/V1 and never the V2 login', async () => {
	const api = loadApi()
	await api.getState('SER')
	await api.setFixedTemperature('SER', 50)
	assert.strictEqual(sent.at(-1).temperature, '50')
	await api.turnOn('SER', 53)
	assert.strictEqual(sent.at(-1).temperature, '53')
	await api.turnOff('SER')
	assert.deepStrictEqual(requests, [
		'HA/V1/getAPIkey.php', 'HA/V1/getMainScreenData.php', 'HA/V1/setFixedTemperature.php',
		'HA/V1/turnOnManually.php', 'HA/V1/turnOffFixedTemperature.php', 'HA/V1/turnOffManually.php'
	])
	assert.strictEqual(v2Logins, 0)
})

test('showers today comes from V2 with its own key', async () => {
	const api = loadApi()
	assert.deepStrictEqual(await api.getAmountOfShowers('SER', 0), { totalShowers: 2 })
	assert.deepStrictEqual(requests, ['V2/getSecretKey.php', 'V2/getAmountOfShowers.php'])
})

test('a refused login is an error, not a key', async () => {
	const api = loadApi('wrong')
	await assert.rejects(api.getState('SER'), /login failed/)
	assert.deepStrictEqual(requests, ['HA/V1/getAPIkey.php'])
})
