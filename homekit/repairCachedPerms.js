// Accessories cached under HAP-NodeJS 1 (or by plugin versions that used Perms.READ/WRITE there)
// can come back from the cache with missing permissions, and HAP-NodeJS 2 then leaves out the
// whole accessory. Give cached copies of our custom characteristics their current permissions.
// The accessory, its IDs and its values stay the same.
module.exports = (service, customCharacteristics, log) => {
	for (const Custom of customCharacteristics) {
		const cached = service.characteristics.find(characteristic => characteristic.UUID === Custom.UUID)
		if (!cached)
			continue
		const perms = new Custom().props.perms
		if (JSON.stringify(cached.props.perms) !== JSON.stringify(perms)) {
			log.easyDebug(`Fixing permissions of cached characteristic "${cached.displayName}"`)
			cached.setProps({ perms })
		}
	}
}
