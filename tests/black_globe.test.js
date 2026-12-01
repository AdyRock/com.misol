'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

const originalLoad = Module._load;
Module._load = function(request, ...args)
{
    if (request === 'homey')
    {
        return { Device: class {}, Driver: class {} };
    }
    return originalLoad.call(this, request, ...args);
};
const BlackGlobeDevice = require('../drivers/black_globe/device');
const BlackGlobeDriver = require('../drivers/black_globe/driver');
Module._load = originalLoad;

test('discovers WN38 readings separately for each gateway, including zero', async () =>
{
    const driver = new BlackGlobeDriver();
    driver.homey = { app: { detectedGateways: [
        { PASSKEY: 'first', bgt: '18.14' },
        { PASSKEY: 'second', bgt: 0 },
        { PASSKEY: 'other', tempf: '70' },
        { bgt: '18.14' }
    ] } };

    const devices = await driver.onPairListDevices();
    assert.deepEqual(devices.map(device => device.data.PASSKEY), ['first', 'second']);
    assert.notEqual(devices[0].data.id, devices[1].data.id);
});

test('updates temperatures and battery voltage only from the paired gateway', async () =>
{
    const device = new BlackGlobeDevice();
    const values = {};
    const settings = {};
    const errors = [];
    device.homey = { app: { logError: error => errors.push(error), updateLog() {} } };
    device.getData = () => ({ id: 'paired', PASSKEY: 'paired' });
    device.getSetting = key => settings[key];
    device.setSettings = async update => Object.assign(settings, update);
    device.setCapabilityValue = async (capability, value) => { values[capability] = value; };

    await device.onInit();
    await device.updateCapabilities({ PASSKEY: 'other', bgt: '100' });
    assert.deepEqual(values, {});
    await device.updateCapabilities({
        PASSKEY: 'paired', stationtype: 'GW2000A_V3.3.3',
        bgt: '18.14', wbgt: '20.30', bgtbatt: '1.44'
    });
    assert.ok(Math.abs(values.measure_temperature - (-7.7)) < 1e-10);
    assert.ok(Math.abs(values['measure_temperature.wbgt'] - (-6.5)) < 1e-10);
    assert.equal(values['measure_voltage.battery'], 1.44);
    assert.deepEqual(settings, { gatewayID: 'paired', stationType: 'GW2000A_V3.3.3' });

    await device.updateCapabilities({ PASSKEY: 'paired', bgt: 0, wbgt: '', bgtbatt: 'bad' });
    assert.ok(Math.abs(values.measure_temperature - (-17.77777777777778)) < 1e-10);
    assert.ok(Math.abs(values['measure_temperature.wbgt'] - (-6.5)) < 1e-10);
    assert.equal(values['measure_voltage.battery'], 1.44);
    assert.equal(errors.length, 2);
});
