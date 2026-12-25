const { shouldLogHistory } = require('./historyThrottle')

module.exports = (device, platform) => {
	const Characteristic = platform.api.hap.Characteristic
	const log = platform.log
	const dolphinApi = platform.dolphinApi
	const HapError = () => {
		return new platform.api.hap.HapStatusError(-70402)
	}

	const updateDeviceState = (state) => {

		// update cache
		if (state.fixedTemperature && state.fixedTemperature === 'ON')
			device.state.fixedTemperature = 'ON'
		else
			device.state.fixedTemperature = 'OFF'
		if (state.Power && device.state.Power !== state.Power)
			device.state.Power = state.Power
		if (state.Power && device.state.Power !== state.Power)
			device.state.Power = state.Power
		if (state.Temperature && device.state.Temperature !== state.Temperature)
			device.state.Temperature = state.Temperature
		// right after the user changed the dial, keep the user's choice instead of the (possibly stale) server value
		const userEditing = isUserEditing()
		if (!userEditing && state.targetTemperature && device.state.targetTemperature !== state.targetTemperature)
			device.state.targetTemperature = state.targetTemperature
		if (state.showerTemperature)
			device.state.showerTemperature = state.showerTemperature


		if (device.hotWaterSensor && device.SensorService && device.boilTarget && device.state.Temperature >= device.boilTarget) {
			log.easyDebug(`"Hot Water" is ready for ${device.deviceName}`)
			device.boilTarget = null
			device.SensorService.getCharacteristic(device.SensorCharacteristic).updateValue(1)
			setTimeout(() => {
				device.SensorService.getCharacteristic(device.SensorCharacteristic).updateValue(0)
			}, 5000)
		}

		if (device.ConnectionSensorService)
			device.ConnectionSensorService.getCharacteristic(Characteristic.ContactSensorState).updateValue(1)

		// update HomeKit
		if (device.state.Power === 'ON') {
			device.ThermostatService.getCharacteristic(Characteristic.CurrentHeatingCoolingState).updateValue(1)
			device.ThermostatService.getCharacteristic(Characteristic.TargetHeatingCoolingState).updateValue(1)
			device.ThermostatService.getCharacteristic(device.customCharacteristic.ValvePosition).updateValue(100)
			if (device.loggingService) {
				const entry = {time: Math.round(new Date().valueOf() / 1000), currentTemp: device.state.Temperature, setTemp: device.state.targetTemperature, valvePosition: 100}
				if (shouldLogHistory(device.lastHistoryEntry, entry)) {
					device.loggingService.addEntry(entry)
					device.lastHistoryEntry = entry
				}
				device.ThermostatService.getCharacteristic(device.customCharacteristic.ValvePosition).updateValue(100)
			}
		} else {
			if (device.state.fixedTemperature === 'ON' || userEditing)
				device.ThermostatService.getCharacteristic(Characteristic.TargetHeatingCoolingState).updateValue(1)
			else
				device.ThermostatService.getCharacteristic(Characteristic.TargetHeatingCoolingState).updateValue(0)

			// boiler is fully off (and not just about to start): forget the pending "hot water" request
			if (device.state.fixedTemperature !== 'ON' && !userEditing && !(Date.now() < device.showerStartUntil))
				device.boilTarget = null
			device.ThermostatService.getCharacteristic(Characteristic.CurrentHeatingCoolingState).updateValue(0)
			if (device.loggingService) {
				const setTempToReport = device.state.fixedTemperature === 'ON' ? device.state.targetTemperature : 0
				const entry = {time: Math.round(new Date().valueOf() / 1000), currentTemp: device.state.Temperature, setTemp: setTempToReport, valvePosition: 0}
				if (shouldLogHistory(device.lastHistoryEntry, entry)) {
					device.loggingService.addEntry(entry)
					device.lastHistoryEntry = entry
				}
				device.ThermostatService.getCharacteristic(device.customCharacteristic.ValvePosition).updateValue(0)
			}
		}

		device.ThermostatService.getCharacteristic(Characteristic.CurrentTemperature).updateValue(device.state.Temperature)
		device.ThermostatService.getCharacteristic(Characteristic.TargetTemperature).updateValue(device.state.targetTemperature || 37)


		if (device.enableShowerSwitches && state.showerTemperature) {
			for (const switchDrop of Object.keys(device.showerSwitches)) {
				const dropFound = state.showerTemperature.find(shower => shower.drop == switchDrop)
				if (dropFound) {
					device.showerSwitches[switchDrop].getCharacteristic(device.customCharacteristic.DropTemp).updateValue(dropFound.temp)
					if (state.Temperature >= dropFound.temp)
						device.showerSwitches[switchDrop].getCharacteristic(Characteristic.On).updateValue(true)
					else
						device.showerSwitches[switchDrop].getCharacteristic(Characteristic.On).updateValue(false)
				}
			}
		}
	}

	const setUpdate = (res) => {
		const state = res && res.Status
		if (state)
			setTimeout(() => updateDeviceState(state), 1000)
		else
			// turning on once or off doesn't return the new state: read it shortly after.
			// If that fails, the regular refresh catches up.
			setTimeout(() => {
				dolphinApi.getState(device.deviceName)
					.then(updateDeviceState)
					.catch(err => log.easyDebug(`Can't read the new state yet: ${err}`))
			}, 2000)
	}

	const errHandler = (err) => {
		log.error('The plugin could not set the state - ERROR OCCURRED:')
		log.error(err.message || err.stack || err)
	}

	// How long to trust the user's dial choice over values coming back from the server
	const USER_EDIT_GRACE_MS = 60000
	// The Home app sends "turn on" and "new temperature" as separate writes. Wait a moment
	// so both arrive and only one request (with the final temperature) goes to the boiler.
	const HEAT_DEBOUNCE_MS = 1500

	const isUserEditing = () => !!device.userEditUntil && Date.now() < device.userEditUntil
	const markUserEdit = () => { device.userEditUntil = Date.now() + USER_EDIT_GRACE_MS }

	const cancelPendingHeat = () => {
		if (device.pendingHeatTimer) {
			clearTimeout(device.pendingHeatTimer)
			device.pendingHeatTimer = null
		}
	}

	const scheduleHeat = () => {
		cancelPendingHeat()
		device.pendingHeatTimer = setTimeout(() => {
			device.pendingHeatTimer = null
			const temp = device.state.targetTemperature || 37
			device.boilTarget = temp
			log.easyDebug(`Setting Device ${device.deviceName} with Temperature ${temp}ºC`)
			dolphinApi.setFixedTemperature(device.deviceName, temp)
				.then(setUpdate)
				.catch(errHandler)
		}, HEAT_DEBOUNCE_MS)
	}

	return {

		get: {

			refreshState: () => {
				dolphinApi.getState(device.deviceName)
					.then(updateDeviceState)
					.catch(err => {
						log.error('The plugin could not refresh the status - ERROR OCCURRED:')
						log.error(err.message || err.stack || err)
						device.ThermostatService.getCharacteristic(Characteristic.CurrentHeatingCoolingState).updateValue(HapError())
						if (device.SensorService)
							device.SensorService.getCharacteristic(device.SensorCharacteristic).updateValue(HapError())
						if (device.enableShowerSwitches)
							for (const switchDrop of Object.keys(device.showerSwitches))
								device.showerSwitches[switchDrop].getCharacteristic(Characteristic.On).updateValue(HapError())

						if (device.ConnectionSensorService)
							device.ConnectionSensorService.getCharacteristic(Characteristic.ContactSensorState).updateValue(0)
					})
			},

			refreshShowersToday: () => {
				dolphinApi.getAmountOfShowers(device.deviceName, device.resetHour)
					.then(state => {
						log.easyDebug(`Updating new "Showers Today" Value (${state.totalShowers}) for ${device.deviceName}`)
						device.ThermostatService.getCharacteristic(device.customCharacteristic.ShowersToday).updateValue(state.totalShowers)
					})
					.catch(err => {
						log.error('The plugin could not refresh the "Showers Today" status - ERROR OCCURRED:')
						log.error(err.message || err.stack || err)
					})
			}
		},
	
		set: {
			TargetHeatingCoolingState: (state) => {
				if (!state) {
					cancelPendingHeat()
					device.boilTarget = null
					device.userEditUntil = null
					device.showerStartUntil = null
					log.easyDebug(`Turning OFF Device ${device.deviceName}`)
					return dolphinApi.turnOff(device.deviceName)
						.then(setUpdate)
						.catch(errHandler)
				} else {
					markUserEdit()
					log.easyDebug(`Turning ON Device ${device.deviceName}`)
					scheduleHeat()
					return Promise.resolve()
				}
			},

			TargetTemperature: (temp) => {
				markUserEdit()
				device.state.targetTemperature = temp
				scheduleHeat()
				return Promise.resolve()
			},

			ShowerSwitch: (numberOfShowers) => {
				const drop = (device.state.showerTemperature || []).find(shower => shower.drop == numberOfShowers)
				// the API heats to a temperature, so use the one Dolphin lists for this many showers
				if (!drop) {
					log.error(`Can't heat for ${numberOfShowers} showers: Dolphin didn't report the temperature it needs`)
					return Promise.reject(HapError())
				}
				device.boilTarget = drop.temp
				// the boiler may still read as off for a moment: don't forget the "hot water" request
				device.showerStartUntil = Date.now() + USER_EDIT_GRACE_MS
				log.easyDebug(`Turning ON Device ${device.deviceName} for ${numberOfShowers} Showers (${drop.temp}ºC)`)
				return dolphinApi.turnOn(device.deviceName, drop.temp)
					.then(setUpdate)
					.catch(errHandler)
			}
		}
	}
}