'use strict';

const { Driver } = require('homey');

class TempDriver extends Driver
{
    /**
     * onInit is called when the driver is initialized.
     */
    async onInit()
    {
        this.homey.app.updateLog('TempDriver has been initialized');
    }

    /**
     * onPairListDevices is called when a user is adding a device and the 'list_devices' view is called.
     * This should return an array with the data of devices that are available for pairing.
     */
    async onPairListDevices()
    {
        var devices = [];
        for (const gateway of this.homey.app.detectedGateways)
        {
            // Look for extra channels
            for (var i = 1; i <= 8; i++)
            {
                const tempXMeter = "temp" + i + "f";
                const humXMeter = "humidity" + i;
                if (gateway[tempXMeter] !== undefined && gateway[tempXMeter] !== null && gateway[tempXMeter] !== "" && !gateway[humXMeter])
                {
                    const meter = { name: `Temperature : Channel ${i}`, data: { id: gateway.PASSKEY + "_" + i, PASSKEY: gateway.PASSKEY, meterNumber: i } };
                    devices.push(meter);
                }
            }
        }

        return devices;
    }

    async onPair(session)
    {
        session.setHandler('list_devices', this.onPairListDevices.bind(this));
        session.setHandler('list_my_devices', this.onPairListDevices.bind(this));
        this.homey.app.registerGatewayPairHandlers(session);
    }
}

module.exports = TempDriver;