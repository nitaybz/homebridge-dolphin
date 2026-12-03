const axios = require('axios');
const FormData = require('form-data');

let log, token
const REQUEST_TIMEOUT = 10000

module.exports = function (platform) {
	log = platform.log
	let statePromise
	let tokenPromise

	const getSecretKey = () => {
		if (token)
			return Promise.resolve(token)

		if (!tokenPromise) {
			tokenPromise = new Promise((resolve, reject) => {
				let data = new FormData();
				data.append('email', platform.email);
				data.append('password', platform.password);
				
				const config = {
					method: 'post',
					url: 'https://api.dolphinboiler.com/V2/getSecretKey.php',
					headers: { 
						...data.getHeaders()
					},
					data : data
				}

				axiosRequest(config)
					.then(response => {
						if (response.access_token) {
							token = response.access_token
							resolve(token)
						} else reject(response)
					})
					.catch(error => {
						reject(error)
					})
					.finally(() => {
						tokenPromise = null
					})
			})
		}
		return tokenPromise
	}

	const isAuthError = (err) => {
		const message = String((err && err.message) || err || '')
		return /auth/i.test(message) || /status code 40[13]/.test(message)
	}

	// Send a request that needs the account key. If Dolphin refuses the saved key
	// (for example after a server-side change), log in again once and retry.
	const authedRequest = async (endpoint, fields, retried = false) => {
		let secretKey
		try {
			secretKey = await getSecretKey()
		} catch (err) {
			log.easyDebug(`Can't Get Secret Key: ${err}`)
			throw err
		}

		const data = new FormData()
		for (const [key, value] of Object.entries(fields))
			data.append(key, value)
		data.append('email', platform.email)
		data.append('secretKey', secretKey)

		const config = {
			method: 'post',
			url: `https://api.dolphinboiler.com/V2/${endpoint}`,
			headers: {
				...data.getHeaders()
			},
			data : data
		}

		try {
			return await axiosRequest(config)
		} catch (err) {
			if (!retried && isAuthError(err)) {
				log('Dolphin refused the saved login key, logging in again...')
				if (token === secretKey)
					token = null
				return authedRequest(endpoint, fields, true)
			}
			throw err
		}
	}

	return {
	
		getState: (deviceName) => {
			if (!statePromise) {
				statePromise = authedRequest('getMainScreenData.php', { deviceName })
					.finally(() => {
						statePromise = null
					})
			}
			return statePromise
		},
	
		setFixedTemperature: (deviceName, targetTemperature) => {
			return authedRequest('setFixedTemperature.php', { deviceName, temperature: targetTemperature || '' })
		},
	
		turnOn: (deviceName, targetTemperature, quantity) => {
			return authedRequest('turnOnManually.php', { deviceName, quantity: quantity || '', targetTemperature: targetTemperature || '' })
		},
	
		turnOff: (deviceName) => {
			return authedRequest('turnOffManually.php', { deviceName })
		},

		getAmountOfShowers: (deviceName, resetHour) => {
			const hourNow = new Date().getHours()
			let startDateTime = new Date(new Date().setHours(resetHour,0,0,0))
			let endDateTime = new Date(new Date().setHours(resetHour + 24,0,0,0))
			if (hourNow < resetHour) {
				startDateTime = new Date(new Date().setHours(resetHour - 24,0,0,0))
				endDateTime = new Date(new Date().setHours(resetHour,0,0,0))
			}
			return authedRequest('getAmountOfShowers.php', {
				deviceName,
				startDateTime: toLocalISOString(startDateTime),
				endDateTime: toLocalISOString(endDateTime)
			})
		}
	}
}

const axiosRequest = (config) => {
	return new Promise((resolve, reject) => {
		config.timeout = REQUEST_TIMEOUT
		axios(config)
			.then(function (response) {
				const res = response
				if (res.error || res.data.Error) {
					reject(res.error || res.data.Error)
					return
				}
				log.easyDebug('Response:', JSON.stringify(res.data))
				resolve(res.data)
			})
			.catch(function (error) {
				try {
					const errMessage = error.toJSON().message
					reject(errMessage)
				} catch(err) {
					reject(error)
				}
			})
	})
}

const toLocalISOString = d => {
	return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString()
}