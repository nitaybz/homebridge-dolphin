const { test } = require('node:test')
const assert = require('node:assert')
const createCustomCharacteristics = require('../homekit/customCharacteristic')
const repairCachedPerms = require('../homekit/repairCachedPerms')

// Just enough of HAP-NodeJS 2, where the deprecated Perms.READ / Perms.WRITE no longer exist
class Characteristic {
	constructor(displayName, UUID, props = {}) {
		this.displayName = displayName
		this.UUID = UUID
		this.props = { ...props }
	}
	setProps(props) { Object.assign(this.props, props); return this }
	getDefaultValue() { return 0 }
}
const hap = {
	Characteristic,
	Formats: { DATA: 'data', FLOAT: 'float', INT: 'int', UINT8: 'uint8' },
	Units: { CELSIUS: 'celsius', PERCENTAGE: 'percentage' },
	Perms: { PAIRED_READ: 'pr', PAIRED_WRITE: 'pw', NOTIFY: 'ev' },
}
const log = { easyDebug: () => {} }
const custom = createCustomCharacteristics(hap)

test('custom characteristics only use permissions that exist in HAP-NodeJS 2', () => {
	for (const [name, Custom] of Object.entries(custom)) {
		const { perms } = new Custom().props
		assert.ok(perms.length, `${name} has no permissions`)
		assert.ok(perms.every(perm => Object.values(hap.Perms).includes(perm)), `${name}: ${perms}`)
	}
})

test('repairs missing permissions on characteristics restored from the cache', () => {
	const valve = new Characteristic('Valve Position', custom.ValvePosition.UUID, { perms: [null, 'ev'], maxValue: 100 })
	const command = new Characteristic('Program Command', custom.ProgramCommand.UUID, { perms: [null] })
	const other = new Characteristic('Other', 'OTHER', { perms: ['pr'] })
	repairCachedPerms({ characteristics: [valve, command, other] }, [custom.ValvePosition, custom.ProgramCommand, custom.ProgramData], log)
	assert.deepStrictEqual(valve.props, { perms: ['pr', 'ev'], maxValue: 100 })
	assert.deepStrictEqual(command.props.perms, ['pw'])
	assert.deepStrictEqual(other.props.perms, ['pr'])
})

test('leaves correct permissions alone', () => {
	const valve = new Characteristic('Valve Position', custom.ValvePosition.UUID, { perms: ['pr', 'ev'] })
	valve.setProps = () => assert.fail('should not be changed')
	repairCachedPerms({ characteristics: [valve] }, [custom.ValvePosition], log)
})
