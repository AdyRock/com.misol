'use strict';

const { Driver } = require('homey');

class BlackGlobeDriver extends Driver
{
    async onPairListDevices()
    {
        return this.homey.app.detectedGateways
            .filter(gateway => gateway.PASSKEY && gateway.bgt !== undefined)
            .map(gateway => ({
                name: 'WN38 Black Globe Thermometer',
                data: { id: gateway.PASSKEY, PASSKEY: gateway.PASSKEY }
            }));
    }

    async onPair(session)
    {
        session.setHandler('list_devices', this.onPairListDevices.bind(this));
        session.setHandler('list_my_devices', this.onPairListDevices.bind(this));
        this.homey.app.registerGatewayPairHandlers(session);
    }
}

module.exports = BlackGlobeDriver;
