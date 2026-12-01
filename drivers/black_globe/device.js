'use strict';

const { Device } = require('homey');

class BlackGlobeDevice extends Device
{
    async onInit()
    {
        if (!this.getSetting('gatewayID'))
        {
            await this.setSettings({ gatewayID: this.getData().id }).catch(this.homey.app.logError);
        }
        this.stationType = this.getSetting('stationType');
        this.homey.app.updateLog('BlackGlobeDevice has been initialized');
    }

    async updateCapabilities(gateway)
    {
        if (gateway.PASSKEY !== this.getData().PASSKEY)
        {
            return;
        }

        if (!this.stationType && gateway.stationtype)
        {
            this.stationType = gateway.stationtype;
            await this.setSettings({ stationType: this.stationType }).catch(this.homey.app.logError);
        }

        const measurements = [
            ['bgt', 'measure_temperature', true],
            ['wbgt', 'measure_temperature.wbgt', true],
            ['bgtbatt', 'measure_voltage.battery', false]
        ];

        for (const [field, capability, isTemperature] of measurements)
        {
            if (gateway[field] === undefined || gateway[field] === null)
            {
                continue;
            }

            const value = Number(gateway[field]);
            if (String(gateway[field]).trim() === '' || !Number.isFinite(value))
            {
                this.homey.app.logError(new Error(`Invalid WN38 ${field} value`));
                continue;
            }

            const measurement = isTemperature ? (value - 32) * 5 / 9 : value;
            await this.setCapabilityValue(capability, measurement).catch(this.homey.app.logError);
        }
    }
}

module.exports = BlackGlobeDevice;
