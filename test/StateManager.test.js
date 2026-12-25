const { test, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert')
const createStateManager = require('../homekit/StateManager')

// Minimal fakes for HAP characteristics and services
const makeChar = (name) => ({ name, value: undefined, updates: [], updateValue(v) { this.value = v; this.updates.push(v); return this } })
const makeService = () => {
	const chars = new Map()
	return {
		chars,
		getCharacteristic(c) {
			const key = typeof c === 'string' ? c : c.name
			if (!chars.has(key)) chars.set(key, makeChar(key))
			return chars.get(key)
		}
	}
}

const Characteristic = {
	CurrentHeatingCoolingState: { name: 'CurrentHeatingCoolingState' },
	TargetHeatingCoolingState: { name: 'TargetHeatingCoolingState' },
	CurrentTemperature: { name: 'CurrentTemperature' },
	TargetTemperature: { name: 'TargetTemperature' },
	ContactSensorState: { name: 'ContactSensorState' },
	OccupancyDetected: { name: 'OccupancyDetected' },
	On: { name: 'On' },
}

let api, device, sm, serverState

const setup = (initialState) => {
	serverState = { Power: 'OFF', fixedTemperature: 'OFF', Temperature: 45, targetTemperature: 40, ...initialState }
	api = {
		calls: [],
		getState: async () => ({ ...serverState }),
		setFixedTemperature: async (name, temp) => { api.calls.push(['setFixedTemperature', temp]); return { Status: { ...serverState } } },
		turnOff: async () => { api.calls.push(['turnOff']); return { Success: 'Done' } },
		turnOn: async (name, temp) => { api.calls.push(['turnOn', temp]); return { Success: 'Done' } },
		getAmountOfShowers: async () => ({ totalShowers: 0 }),
	}
	const log = () => {}
	log.easyDebug = () => {}
	log.error = () => {}
	const platform = { api: { hap: { Characteristic, HapStatusError: class extends Error {} } }, log, dolphinApi: api }
	device = {
		deviceName: 'SER1',
		state: { Power: 'OFF', fixedTemperature: 'OFF', Temperature: 45, targetTemperature: 40 },
		hotWaterSensor: 'OccupancySensor',
		SensorCharacteristic: Characteristic.OccupancyDetected,
		SensorService: makeService(),
		ThermostatService: makeService(),
		customCharacteristic: { ValvePosition: 'ValvePosition', ShowersToday: 'ShowersToday', DropTemp: 'DropTemp' },
		showerSwitches: {},
	}
	sm = createStateManager(device, platform)
}

const flush = async (ms) => {
	mock.timers.tick(ms)
	for (let i = 0; i < 10; i++) await Promise.resolve()
}
const sensorPulses = () => device.SensorService.getCharacteristic(Characteristic.OccupancyDetected).updates.filter(v => v === 1).length

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
afterEach(() => mock.timers.reset())

test('dial from OFF sends ONE request with the NEW temperature, not the old one', async () => {
	setup()
	// Home app sends mode HEAT then the new temperature right after
	sm.set.TargetHeatingCoolingState(1)
	sm.set.TargetTemperature(60)
	await flush(5000)
	assert.deepStrictEqual(api.calls, [['setFixedTemperature', 60]])
})

test('no false "hot water ready" when the old target was below the current water temp', async () => {
	setup()
	sm.set.TargetHeatingCoolingState(1)
	sm.set.TargetTemperature(60)
	await flush(5000)
	// server still reports old target 40 and water 45 for a while
	sm.get.refreshState()
	await flush(10)
	assert.strictEqual(sensorPulses(), 0)
})

test('sensor fires once when water reaches the requested temperature', async () => {
	setup()
	sm.set.TargetTemperature(60)
	await flush(5000)
	Object.assign(serverState, { Power: 'ON', fixedTemperature: 'ON', targetTemperature: 60, Temperature: 55 })
	sm.get.refreshState(); await flush(10)
	assert.strictEqual(sensorPulses(), 0)
	Object.assign(serverState, { Power: 'OFF', Temperature: 60 })
	sm.get.refreshState(); await flush(10)
	assert.strictEqual(sensorPulses(), 1)
	sm.get.refreshState(); await flush(10)
	assert.strictEqual(sensorPulses(), 1)
})

test('request is not dropped when the first poll still shows the boiler OFF', async () => {
	setup()
	sm.set.TargetTemperature(60)
	await flush(5000)
	// boiler has not switched on yet
	sm.get.refreshState(); await flush(10)
	Object.assign(serverState, { Power: 'OFF', fixedTemperature: 'ON', targetTemperature: 60, Temperature: 61 })
	sm.get.refreshState(); await flush(10)
	assert.strictEqual(sensorPulses(), 1)
})

test('dial is not pushed back to the old server value right after the user changes it', async () => {
	setup()
	sm.set.TargetTemperature(60)
	await flush(5000)
	sm.get.refreshState(); await flush(10) // server still says 40
	const tt = device.ThermostatService.getCharacteristic(Characteristic.TargetTemperature)
	assert.strictEqual(tt.value, 60)
	assert.ok(!tt.updates.includes(40), `dial jumped to 40: ${tt.updates}`)
})

test('turning OFF cancels a pending heat request', async () => {
	setup()
	sm.set.TargetTemperature(60)
	sm.set.TargetHeatingCoolingState(0)
	await flush(5000)
	assert.deepStrictEqual(api.calls, [['turnOff']])
})

test('refresh error marks the sensor, not the thermostat', async () => {
	setup()
	api.getState = async () => { throw new Error('boom') }
	sm.get.refreshState(); await flush(10)
	assert.ok(!device.ThermostatService.chars.has('OccupancyDetected'))
})

test('shower switch heats to the temperature Dolphin lists for that many showers', async () => {
	setup()
	device.state.showerTemperature = [{ drop: 1, temp: 41 }, { drop: 2, temp: 53 }]
	await sm.set.ShowerSwitch(2)
	assert.deepStrictEqual(api.calls, [['turnOn', 53]])
	await assert.rejects(sm.set.ShowerSwitch(5))
	assert.strictEqual(api.calls.length, 1)
})

test('shower switch still reports hot water when the boiler is slow to show as ON', async () => {
	setup()
	device.state.showerTemperature = [{ drop: 2, temp: 53 }]
	await sm.set.ShowerSwitch(2)
	await flush(2000) // first read: still OFF
	Object.assign(serverState, { Power: 'ON', Temperature: 53 })
	sm.get.refreshState(); await flush(10)
	assert.strictEqual(sensorPulses(), 1)
})

test('turning OFF reads the new state shortly after', async () => {
	setup()
	device.state.Power = 'ON'
	await sm.set.TargetHeatingCoolingState(0)
	await flush(2000)
	assert.strictEqual(device.state.Power, 'OFF')
	assert.strictEqual(device.ThermostatService.getCharacteristic(Characteristic.CurrentHeatingCoolingState).value, 0)
})
