const axios = require('axios');
const FormData = require('form-data');

// Dolphin's cloud has two versions of its API, each with its own login key:
//   HA/V1 - used by Dolphin's Home Assistant integration. State and commands go here.
//   V2    - the older one. Only "Showers Today" still needs it (HA/V1 has no getAmountOfShowers).
const API_HOST = 'https://api.dolphinboiler.com'
const HA_V1 = {
	url: `${API_HOST}/HA/V1`,
	loginEndpoint: 'getAPIkey.php',
	keyField: 'API_Key',
	// answers with the key itself as plain text, or "failed"
	readKey: response => typeof response === 'string' && response.trim().length >= 20 ? response.trim() : null
}
const V2 = {
	url: `${API_HOST}/V2`,
	loginEndpoint: 'getSecretKey.php',
	keyField: 'secretKey',
	readKey: response => response && response.access_token
}
const REQUEST_TIMEOUT = 10000

let log

module.exports = function (platform) {
	log = platform.log
	let statePromise
	const keys = new Map()
	const loginPromises = new Map()

	const getKey = (api) => {
		if (keys.has(api))
			return Promise.resolve(keys.get(api))

		if (!loginPromises.has(api)) {
			const login = post(api, api.loginEndpoint, { email: platform.email, password: platform.password }, true)
				.then(response => {
					const key = api.readKey(response)
					if (!key)
						throw new Error('Dolphin login failed (wrong email or password, or a problem at Dolphin)')
					keys.set(api, key)
					return key
				})
				.finally(() => {
					loginPromises.delete(api)
				})
			loginPromises.set(api, login)
		}
		return loginPromises.get(api)
	}

	const isAuthError = (err) => {
		const message = String((err && err.message) || err || '')
		return /auth/i.test(message) || /status code 40[13]/.test(message)
	}

	// Send a request that needs the account key. If Dolphin refuses the saved key
	// (for example after a server-side change), log in again once and retry.
	const authedRequest = async (api, endpoint, fields, retried = false) => {
		let key
		try {
			key = await getKey(api)
		} catch (err) {
			log.easyDebug(`Can't get Dolphin login key: ${err}`)
			throw err
		}

		try {
			return await post(api, endpoint, { ...fields, email: platform.email, [api.keyField]: key })
		} catch (err) {
			if (!retried && isAuthError(err)) {
				log('Dolphin refused the saved login key, logging in again...')
				if (keys.get(api) === key)
					keys.delete(api)
				return authedRequest(api, endpoint, fields, true)
			}
			throw err
		}
	}

	return {
	
		getState: (deviceName) => {
			if (!statePromise) {
				statePromise = authedRequest(HA_V1, 'getMainScreenData.php', { deviceName })
					.finally(() => {
						statePromise = null
					})
			}
			return statePromise
		},
	
		setFixedTemperature: (deviceName, targetTemperature) => {
			return authedRequest(HA_V1, 'setFixedTemperature.php', { deviceName, temperature: targetTemperature || '' })
		},
	
		// Heat once up to a temperature (HA/V1 doesn't take a number of showers)
		turnOn: (deviceName, targetTemperature) => {
			return authedRequest(HA_V1, 'turnOnManually.php', { deviceName, temperature: targetTemperature })
		},
	
		turnOff: (deviceName) => {
			// The boiler may be on at a fixed temperature or just once: stop both
			return authedRequest(HA_V1, 'turnOffFixedTemperature.php', { deviceName })
				.catch(err => log.easyDebug(`Can't turn off the fixed temperature: ${err}`))
				.then(() => authedRequest(HA_V1, 'turnOffManually.php', { deviceName }))
		},

		getAmountOfShowers: (deviceName, resetHour) => {
			const hourNow = new Date().getHours()
			let startDateTime = new Date(new Date().setHours(resetHour,0,0,0))
			let endDateTime = new Date(new Date().setHours(resetHour + 24,0,0,0))
			if (hourNow < resetHour) {
				startDateTime = new Date(new Date().setHours(resetHour - 24,0,0,0))
				endDateTime = new Date(new Date().setHours(resetHour,0,0,0))
			}
			return authedRequest(V2, 'getAmountOfShowers.php', {
				deviceName,
				startDateTime: toLocalISOString(startDateTime),
				endDateTime: toLocalISOString(endDateTime)
			})
		}
	}
}

const post = (api, endpoint, fields, isLogin = false) => {
	const data = new FormData()
	for (const [name, value] of Object.entries(fields))
		data.append(name, value)

	return new Promise((resolve, reject) => {
		axios({
			method: 'post',
			url: `${api.url}/${endpoint}`,
			headers: {
				...data.getHeaders()
			},
			data: data,
			timeout: REQUEST_TIMEOUT
		})
			.then(response => {
				if (response.data && response.data.Error) {
					reject(response.data.Error)
					return
				}
				// a login answers with the key: keep it out of the log
				log.easyDebug('Response:', isLogin ? '(login key)' : JSON.stringify(response.data))
				resolve(response.data)
			})
			.catch(error => {
				try {
					reject(error.toJSON().message)
				} catch (err) {
					reject(error)
				}
			})
	})
}

const toLocalISOString = d => {
	return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString()
}