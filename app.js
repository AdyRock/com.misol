'use strict';
if (process.env.DEBUG === '1')
{
	require('inspector').open(9222, '0.0.0.0', true);
}

const Homey = require('homey');
const http = require('http');
const dgram = require('dgram');
var net = require('net');
const nodemailer = require("nodemailer");

function formatErrorArgs(appInstance, args)
{
	return args.map(arg =>
	{
		if (arg instanceof Error)
		{
			return arg.stack || arg.message;
		}

		if (typeof arg === 'string')
		{
			return arg;
		}

		return appInstance.varToString(arg);
	}).join(' ');
}

class MyApp extends Homey.App
{
	/**
	 * onInit is called when the app is initialized.
	 */
	async onInit()
	{
		this.updateLog('MyApp has been initialized');
		this.diagLog = "";

		const forwardErrorToAppLog = (...args) =>
		{
			this.updateLog(formatErrorArgs(this, args), 0);
		};

		this.logError = forwardErrorToAppLog;

		Homey.App.prototype.error = forwardErrorToAppLog;
		Homey.Driver.prototype.error = forwardErrorToAppLog;
		Homey.Device.prototype.error = forwardErrorToAppLog;

		if (process.env.DEBUG === '1')
		{
			this.homey.settings.set('debugMode', true);
		}
		else
		{
			this.homey.settings.set('debugMode', false);
		}

		this.homeyID = await this.homey.cloud.getHomeyId();
		this.homeyHash = this.homeyID;
		this.homeyHash = this.hashCode(this.homeyHash).toString();

		try
		{
			const homeyLocalURL = await this.homey.cloud.getLocalAddress();
			this.updateLog(`Homey IP: ${homeyLocalURL}`, 0);
			this.homeyIP = homeyLocalURL.split(':')[0];
		}
		catch (err)
		{
			this.updateLog(`Error getting homey IP: ${err.message}`, 0);
			this.scheduleHomeyAddressRetry();
		}

		const savedPort = this.homey.settings.get('port');
		this.pushServerPort = this.validatePushServerPort(savedPort);
		if (Number(savedPort) !== this.pushServerPort)
		{
			this.homey.settings.set('port', this.pushServerPort);
		}

		this.SpeedUnits = this.homey.settings.get('SpeedUnits');
		if (this.SpeedUnits === null)
		{
			this.SpeedUnits = '0';
			this.homey.settings.set('SpeedUnits', this.SpeedUnits);
		}

		this.RainfallUnits = this.homey.settings.get('RainfallUnits');
		if (this.RainfallUnits === null)
		{
			this.RainfallUnits = '0';
			this.homey.settings.set('RainfallUnits', this.RainfallUnits);
		}

		this.runsListener();
		this.detectedGateways = [];
		this.gateways = [];
		this.gatewayConfigurationPromises = new Map();

		this.homey.settings.on('set', key =>
		{
			if (key === 'autoConfigEnabled')
			{
				if (this.homey.settings.get('autoConfigEnabled'))
				{
					this.createBroadcastServer();
				}
				else
				{
					this.safeCloseBroadcastServer();
				}
			}

			if (key === 'port')
			{
				const savedPort = this.homey.settings.get('port');
				this.pushServerPort = this.validatePushServerPort(savedPort);
				if (Number(savedPort) !== this.pushServerPort)
				{
					this.homey.settings.set('port', this.pushServerPort);
					return;
				}
				this.updateLog("Closing server");
				this.server.close();
				this.runsListener();
			}

			if (key === 'SpeedUnits')
			{
				this.SpeedUnits = this.homey.settings.get('SpeedUnits');
				this.changeUnits('SpeedUnits');
			}

			if (key === 'RainfallUnits')
			{
				this.RainfallUnits = this.homey.settings.get('RainfallUnits');
				this.changeUnits('RainfallUnits');
			}

			if (key === 'simData')
			{
				let simData = this.homey.settings.get('simData');
				if (simData)
				{
					var gatewatEntry = -1;
					try
					{
						gatewatEntry = this.detectedGateways.findIndex(x => x.PASSKEY === simData[0].PASSKEY);
					}
					catch (err)
					{
						gatewatEntry = -1;
					}

					if (gatewatEntry === -1)
					{
						this.detectedGateways.push(simData[0]);
					}
					else
					{
						this.detectedGateways[gatewatEntry] = simData[0];
					}
				}
				else
				{
					this.detectedGateways = [];
				}
			}
		});

		// Conditions for moisture sensor
		this.measure_moisture_is_lessCondition = this.homey.flow.getConditionCard('measure_moisture_is_less');
		this.measure_moisture_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let moisture = args.device.getCapabilityValue('measure_moisture');
			return moisture < args.value;
		});

		this.measure_moisture_is_equalCondition = this.homey.flow.getConditionCard('measure_moisture_equal');
		this.measure_moisture_is_equalCondition.registerRunListener(async (args, state) =>
		{
			let moisture = args.device.getCapabilityValue('measure_moisture');
			return moisture === args.value;
		});

		// Conditions for weather station
		this.measure_temperature_feelsLike_is_lessCondition = this.homey.flow.getConditionCard('measure_temperature.feelsLike_is_less');
		this.measure_temperature_feelsLike_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_temperature.feelsLike');
			return value < args.value;
		});

		this.measure_temperature_feelsLike_equalCondition = this.homey.flow.getConditionCard('measure_temperature.feelsLike_equal');
		this.measure_temperature_feelsLike_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_temperature.feelsLike');
			return value === args.value;
		});

		this.measure_temperature_dewPoint_is_lessCondition = this.homey.flow.getConditionCard('measure_temperature.dewPoint_is_less');
		this.measure_temperature_dewPoint_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_temperature.dewPoint');
			return value < args.value;
		});

		this.measure_temperature_dewPoint_equalCondition = this.homey.flow.getConditionCard('measure_temperature.dewPoint_equal');
		this.measure_temperature_dewPoint_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_temperature.dewPoint');
			return value === args.value;
		});

		this.measure_rain_rate_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.rate_is_less');
		this.measure_rain_rate_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.rate');
			return value < args.value;
		});

		this.measure_rain_rate_equalCondition = this.homey.flow.getConditionCard('measure_rain.rate_equal');
		this.measure_rain_rate_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.rate');
			return value === args.value;
		});

		this.measure_rain_event_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.event_is_less');
		this.measure_rain_event_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.event');
			return value < args.value;
		});

		this.measure_rain_event_equalCondition = this.homey.flow.getConditionCard('measure_rain.event_equal');
		this.measure_rain_event_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.event');
			return value === args.value;
		});

		this.measure_rain_hourly_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.hourly_is_less');
		this.measure_rain_hourly_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.hourly');
			return value < args.value;
		});

		this.measure_rain_hourly_equalCondition = this.homey.flow.getConditionCard('measure_rain.hourly_equal');
		this.measure_rain_hourly_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.hourly');
			return value === args.value;
		});

		this.measure_rain_daily_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.daily_is_less');
		this.measure_rain_daily_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.daily');
			return value < args.value;
		});

		this.measure_rain_daily_equalCondition = this.homey.flow.getConditionCard('measure_rain.daily_equal');
		this.measure_rain_daily_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.daily');
			return value === args.value;
		});

		this.measure_rain_weekly_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.weekly_is_less');
		this.measure_rain_weekly_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.weekly');
			return value < args.value;
		});

		this.measure_rain_weekly_equalCondition = this.homey.flow.getConditionCard('measure_rain.weekly_equal');
		this.measure_rain_weekly_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.weekly');
			return value === args.value;
		});

		this.measure_rain_monthly_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.monthly_is_less');
		this.measure_rain_monthly_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.monthly');
			return value < args.value;
		});

		this.measure_rain_monthly_equalCondition = this.homey.flow.getConditionCard('measure_rain.monthly_equal');
		this.measure_rain_monthly_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.monthly');
			return value === args.value;
		});

		this.measure_rain_yearly_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.yearly_is_less');
		this.measure_rain_yearly_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.yearly');
			return value < args.value;
		});

		this.measure_rain_yearly_equalCondition = this.homey.flow.getConditionCard('measure_rain.yearly_equal');
		this.measure_rain_yearly_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.yearly');
			return value === args.value;
		});

		this.measure_rain_total_is_lessCondition = this.homey.flow.getConditionCard('measure_rain.total_is_less');
		this.measure_rain_total_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.total');
			return value < args.value;
		});

		this.measure_rain_total_equalCondition = this.homey.flow.getConditionCard('measure_rain.total_equal');
		this.measure_rain_total_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_rain.total');
			return value === args.value;
		});

		this.measure_hours_since_rained_is_lessCondition = this.homey.flow.getConditionCard('measure_hours_since_rained_is_less');
		this.measure_hours_since_rained_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_hours_since_rained');
			return value < args.value;
		});

		this.measure_hours_since_rained_equalCondition = this.homey.flow.getConditionCard('measure_hours_since_rained_equal');
		this.measure_hours_since_rained_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_hours_since_rained');
			return value === args.value;
		});

		// Lightningconditions
		this.measure_lightning_is_lessCondition = this.homey.flow.getConditionCard('measure_lightning_is_less');
		this.measure_lightning_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_lightning');
			return value < args.value;
		});

		this.measure_lightning_equalCondition = this.homey.flow.getConditionCard('measure_lightning_equal');
		this.measure_lightning_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_lightning');
			return value === args.value;
		});

		this.measure_lightning_num_is_lessCondition = this.homey.flow.getConditionCard('measure_lightning_num_is_less');
		this.measure_lightning_num_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_lightning_num');
			return value < args.value;
		});

		this.measure_lightning_num_equalCondition = this.homey.flow.getConditionCard('measure_lightning_num_equal');
		this.measure_lightning_num_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_lightning_num');
			return value === args.value;
		});

		// PM2.5 conditions
		this.measure_aqi_is_lessCondition = this.homey.flow.getConditionCard('measure_aqi_is_less');
		this.measure_aqi_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi');
			return value < args.value;
		});

		this.measure_aqi_equalCondition = this.homey.flow.getConditionCard('measure_aqi_equal');
		this.measure_aqi_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi');
			return value === args.value;
		});

		this.measure_aqi_avg_is_lessCondition = this.homey.flow.getConditionCard('measure_aqi.avg_is_less');
		this.measure_aqi_avg_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi.avg');
			return value < args.value;
		});

		this.measure_aqi_avg_equalCondition = this.homey.flow.getConditionCard('measure_aqi.avg_equal');
		this.measure_aqi_avg_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi.avg');
			return value === args.value;
		});

		// PM10 conditions
		this.measure_aqi10_is_lessCondition = this.homey.flow.getConditionCard('measure_aqi.pm10_is_less');
		this.measure_aqi10_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi.pm10');
			return value < args.value;
		});

		this.measure_aqi10_equalCondition = this.homey.flow.getConditionCard('measure_aqi.pm10_equal');
		this.measure_aqi10_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi.pm10');
			return value === args.value;
		});

		this.measure_aqi10_avg_is_lessCondition = this.homey.flow.getConditionCard('measure_aqi.pm10_avg_is_less');
		this.measure_aqi10_avg_is_lessCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi.pm10_avg');
			return value < args.value;
		});

		this.measure_aqi10_avg_equalCondition = this.homey.flow.getConditionCard('measure_aqi.pm10_avg_equal');
		this.measure_aqi10_avg_equalCondition.registerRunListener(async (args, state) =>
		{
			let value = args.device.getCapabilityValue('measure_aqi.pm10_avg');
			return value === args.value;
		});

		this.motionReadyCondition = this.homey.flow.getConditionCard('motionReadyCondition');
		this.motionReadyCondition.registerRunListener(async (args, state) =>
		{
			await args.device.nowImage.update();
			let remainingTime = args.waitTime * 10;
			while ((remainingTime > 0) && args.device.updatingEventImage)
			{
				// Wait for image to update
				await this.homey.app.asyncDelay(100);
				remainingTime--;
			}
			return !args.device.updatingEventImage;
		});

		// Actions
		this.updateImage = this.homey.flow.getActionCard('updateImage');
		this.updateImage.registerRunListener(async (args, state) =>
		{
			let err = await args.device.nowImage.update();
			if (!err)
			{
				let tokens = {
					'image': args.device.nowImage
				};

				args.device.driver.snapshotReadyTrigger
					.trigger(args.device, tokens)
					.catch(args.device.error)
					.then(args.device.log('Now Snapshot ready (' + args.device.id + ')'));
			}
			return err;
		});


		// Triggers
		this.measure_aq25_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_aq_changed');
		this.measure_aq25_changedTrigger.registerRunListener(async (args, state) =>
		{
			// If true, this flow should run
			const argValue = parseInt(args.measure_aq);

			if (args.compare_type === '<=')
			{
				// Check <=
				return state.value <= argValue;
			}
			else if (args.compare_type === '==')
			{
				// Check <=
				return state.value == argValue;
			}
			else if (args.compare_type === '>=')
			{
				// Check <=
				return state.value >= argValue;
			}

			return false;
		});

		this.measure_aq25_avg_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_aq.avg_changed');
		this.measure_aq25_avg_changedTrigger.registerRunListener(async (args, state) =>
		{
			// If true, this flow should run
			const argValue = parseInt(args.measure_aq);

			if (args.compare_type === '<=')
			{
				// Check <=
				return state.value <= argValue;
			}
			else if (args.compare_type === '==')
			{
				// Check <=
				return state.value == argValue;
			}
			else if (args.compare_type === '>=')
			{
				// Check <=
				return state.value >= argValue;
			}

			return false;
		});

		this.measure_rain_daily_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.daily_changed');
		this.measure_rain_daily_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_radiation_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_radiation_changed');
		this.measure_radiation_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.alarmPowerFalseTrigger = this.homey.flow.getDeviceTriggerCard('alarm_rain_false');
		this.alarmPowerFalseTrigger.registerRunListener(async (args, state) =>
		{
			return state.value === false;
		});

		this.alarmPowerTrueTrigger = this.homey.flow.getDeviceTriggerCard('alarm_rain_true');
		this.alarmPowerTrueTrigger.registerRunListener(async (args, state) =>
		{
			return state.value === true;
		});

		this.measure_aqi_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_aqi_changed');
		this.measure_aqi_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_aqi_avg_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_aqi.avg_changed');
		this.measure_aqi_avg_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_co2q_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_co2q_changed');
		this.measure_co2q_changedTrigger.registerRunListener(async (args, state) =>
		{
			// If true, this flow should run
			const argValue = parseInt(args.measure_aq);

			if (args.compare_type === '<=')
			{
				// Check <=
				return state.value <= argValue;
			}
			else if (args.compare_type === '==')
			{
				// Check <=
				return state.value == argValue;
			}
			else if (args.compare_type === '>=')
			{
				// Check <=
				return state.value >= argValue;
			}

			return false;
		});

		this.measure_rain_event_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.event_changed');
		this.measure_rain_event_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_rain_hourly_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.hourly_changed');
		this.measure_rain_hourly_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_rain_monthly_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.monthly_changed');
		this.measure_rain_monthly_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_rain_totalchangedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.total_changed');
		this.measure_rain_totalchangedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_rain_weekly_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.weekly_changed');
		this.measure_rain_weekly_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_rain_yearly_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_rain.yearly_changed');
		this.measure_rain_yearly_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_temperature_dewPoint_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_temperature.dewPoint_changed');
		this.measure_temperature_dewPoint_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_temperature_feelsLike_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_temperature.feelsLike_changed');
		this.measure_temperature_feelsLike_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_valve_position_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_valve_position_changed');
		this.measure_valve_position_changedTrigger.registerRunListener(async (args, state) =>
		{
			return true;
		});

		this.measure_valve_position_threshold_changedTrigger = this.homey.flow.getDeviceTriggerCard('measure_valve_position.threshold_changed');
		this.measure_valve_position_threshold_changedTrigger.registerRunListener(async (args, state) =>
		{
			const argValue = Number(args.value);

			if (args.compare_type === '<=')
			{
				return state.value <= argValue;
			}

			if (args.compare_type === '>=')
			{
				return state.value >= argValue;
			}

			return false;
		});

		this.alarmleakFalseTrigger = this.homey.flow.getDeviceTriggerCard('alarm_leak_false');
		this.alarmleakFalseTrigger.registerRunListener(async (args, state) =>
		{
			return state.value === false;
		});

		this.alarmleakTrueTrigger = this.homey.flow.getDeviceTriggerCard('alarm_leak_true');
		this.alarmleakTrueTrigger.registerRunListener(async (args, state) =>
		{
			return state.value === true;
		});

		if (this.homey.settings.get('autoConfigEnabled') === null)
		{
			this.homey.settings.set('autoConfigEnabled', true);
		}

		if (this.homey.settings.get('autoConfigEnabled'))
		{
			this.createBroadcastServer();
		}
	}

	async triggerCo2QChanged(device, tokens, state)
	{
		this.measure_co2q_changedTrigger.trigger(device, tokens, state).catch(this.logError);
	}

	async changeUnits(Units)
	{
		let promises = [];

		const drivers = this.homey.drivers.getDrivers();
		for (const driver in drivers)
		{
			let devices = this.homey.drivers.getDriver(driver).getDevices();
			let numDevices = devices.length;
			for (var i = 0; i < numDevices; i++)
			{
				let device = devices[i];
				if (device.unitsChanged)
				{
					promises.push(device.unitsChanged(Units));
				}
			}
		}

		// Wait for all the checks to complete
		await Promise.allSettled(promises);
	}

	hashCode(s)
	{
		let h = 0;
		for (let i = 0; i < s.length; i++) h = Math.imul(31, h) + s.charCodeAt(i) | 0;
		return h;
	}

	async runsListener()
	{
		const requestListener = (request, response) =>
		{
			let body = '';
			request.on('data', chunk =>
			{
				body += chunk.toString(); // convert Buffer to string
				if (body.length > 10000)
				{
					this.updateLog("Push data error: Payload too large", 0);
					response.writeHead(413);
					response.end('Payload Too Large');
					body = '';
					return;
				}
			});
			request.on('end', () =>
			{
				try
				{
					let bodyMsg = body;
					body = '';
					response.writeHead(200);
					response.end('ok');

					let data = '';
					if (bodyMsg.length === 0)
					{
						// Support for Ambient Weather format
						var fullUrl = request.url.replace('/data/report/', '');
						if (fullUrl.length === 0)
						{
							return;
						}
						var url = require('url');
						var url_parts = url.parse(`?${fullUrl}`, true);
						data = url_parts.query;
					}
					else
					{
						// Misol and Ecowitt format
						data = JSON.parse('{"' + bodyMsg.replace(/&/g, '","').replace(/=/g, '":"') + '"}', function (key, value) { return key === "" ? value : decodeURIComponent(value); });
					}

					this.updateLog(`Push data received:\r\n${this.varToString(data)}`, 1);

					// Update discovery array used to add devices
					var gatewatEntry = this.detectedGateways.findIndex(x => x.PASSKEY === data.PASSKEY);
					if (gatewatEntry === -1)
					{
						this.detectedGateways.push(data);
					}
					else
					{
						this.detectedGateways[gatewatEntry] = data;
					}

					// Get the IP address of the sending system
					let remoteIP = request.headers['x-forwarded-for'] ||
						request.headers['x-real-ip'] ||
						request.connection.remoteAddress ||
						request.socket.remoteAddress ||
						(request.connection.socket ? request.connection.socket.remoteAddress : null);

					// Handle IPv6 mapped IPv4 addresses
					if (remoteIP && remoteIP.includes('::ffff:'))
					{
						remoteIP = remoteIP.replace('::ffff:', '');
					}

					// Handle comma-separated IPs from X-Forwarded-For (take the first one)
					if (remoteIP && remoteIP.includes(','))
					{
						remoteIP = remoteIP.split(',')[0].trim();
					}

					// Add IP to the data object
					if (remoteIP)
					{
						// Add IP to the data object
						data.sourceIP = remoteIP;

						// Save the IP address in the gateway list if it's not already in there
						if (remoteIP !== this.homeyIP && !this.gateways.find(g => (g.id === data.PASSKEY) && (g.ipAddress === remoteIP)))
						{
							this.gateways.push({
								id: data.PASSKEY,
								ipAddress: remoteIP,
							});
						}
						this.updateLog(`Data received from IP: ${remoteIP}`, 1);
					}


					this.homey.api.realtime('com.misol.detectedDevicesUpdated', JSON.stringify(this.detectedGateways, null, 2));

					const drivers = this.homey.drivers.getDrivers();
					for (const driver in drivers)
					{
						let devices = this.homey.drivers.getDriver(driver).getDevices();

						for (let i = 0; i < devices.length; i++)
						{
							let device = devices[i];
							if (device.updateCapabilities)
							{
								device.updateCapabilities(data);
							}
						}
					}

					//                    this.log(data);

					// Use sim data if available
					let simData = this.homey.settings.get('simData');
					if (simData)
					{
						data = simData[0];
						gatewatEntry = this.detectedGateways.findIndex(x => x.PASSKEY === data.PASSKEY);
						if (gatewatEntry === -1)
						{
							this.detectedGateways.push(data);
						}
						else
						{
							this.detectedGateways[gatewatEntry] = data;
						}

						this.homey.api.realtime('com.misol.detectedDevicesUpdated', JSON.stringify(this.detectedGateways, null, 2));

						const drivers = this.homey.drivers.getDrivers();
						for (const driver in drivers)
						{
							let devices = this.homey.drivers.getDriver(driver).getDevices();

							for (let i = 0; i < devices.length; i++)
							{
								let device = devices[i];
								if (device.updateCapabilities)
								{
									device.updateCapabilities(data);
								}
							}
						}
					}
				}
				catch (err)
				{
					this.updateLog(this.varToString(err), 0);
				}
			});
		};

		this.server = http.createServer(requestListener);

		this.pushServerPort = this.validatePushServerPort(this.pushServerPort);

		this.server.listen(this.pushServerPort, () =>
		{
			this.updateLog("Server listening on port: " + this.pushServerPort);
		});

		this.server.on('error', (err) =>
		{
			if (err.code === 'EADDRINUSE')
			{
				this.updateLog('Address in use, retrying...');
				setTimeout(() =>
				{
					this.server.close();
					this.server.listen(this.pushServerPort);
				}, 1000);
			}
			else
			{
				this.updateLog(err.message, 0);
			}
		});

	}

	validatePushServerPort(value)
	{
		const port = Number(value);
		if (!Number.isInteger(port) || (port < 1024) || (port > 65535))
		{
			this.updateLog(`Invalid push server port: ${value}. Use an integer from 1024 to 65535; ports below 1024 require elevated permissions. Using port 7777 instead. Ensure the gateway's Custom Server port matches.`, 0);
			return 7777;
		}
		return port;
	}

	scheduleHomeyAddressRetry()
	{
		if (this.homeyIP)
		{
			return;
		}

		this.homey.setTimeout(async () =>
		{
			try
			{
				const homeyLocalURL = await this.homey.cloud.getLocalAddress();
				this.updateLog(`Homey IP: ${homeyLocalURL}`, 0);
				this.homeyIP = homeyLocalURL.split(':')[0];

				if (this.homey.settings.get('autoConfigEnabled'))
				{
					this.createBroadcastServer();
				}
			}
			catch (err)
			{
				this.updateLog(`Error getting homey IP: ${err.message}`, 0);
				this.scheduleHomeyAddressRetry();
			}
		}, 60000);
	}

	varToString(source)
	{
		try
		{
			if (source === null)
			{
				return "null";
			}
			if (source === undefined)
			{
				return "undefined";
			}
			if (source instanceof Error)
			{
				let stack = source.stack.replace('/\\n/g', '\n');
				return source.message + '\n' + stack;
			}
			if (typeof (source) === "object")
			{
				const getCircularReplacer = () =>
				{
					const seen = new WeakSet();
					return (key, value) =>
					{
						if (typeof value === "object" && value !== null)
						{
							if (seen.has(value))
							{
								return;
							}
							seen.add(value);
						}
						return value;
					};
				};

				return JSON.stringify(source, getCircularReplacer(), 2);
			}
			if (typeof (source) === "string")
			{
				return source;
			}
		}
		catch (err)
		{
			this.updateLog(`VarToString Error: ${err.message}`, 0);
		}

		return source.toString();
	}

	getGatewayStationType(gateway)
	{
		if (!gateway || typeof gateway !== 'object')
		{
			return '';
		}

		const stationType = gateway.stationType || gateway.stationtype || gateway.model || gateway.type;
		if (stationType === null || stationType === undefined)
		{
			return '';
		}

		return String(stationType).trim();
	}

	getGatewayDisplayName(gateway)
	{
		if (!gateway || typeof gateway !== 'object')
		{
			return 'Gateway';
		}

		const passkey = gateway.PASSKEY ? String(gateway.PASSKEY).trim() : '';
		const stationType = this.getGatewayStationType(gateway);
		const sourceIP = gateway.sourceIP ? String(gateway.sourceIP).trim() : '';

		if (stationType && passkey && sourceIP)
		{
			return `${stationType} (${passkey}) - ${sourceIP}`;
		}

		if (stationType && passkey)
		{
			return `${stationType} (${passkey})`;
		}

		if (passkey && sourceIP)
		{
			return `${passkey} - ${sourceIP}`;
		}

		return stationType || passkey || 'Gateway';
	}

	updateLog(newMessage, errorLevel = 1)
	{
		if ((errorLevel == 0) || this.homey.settings.get('logEnabled'))
		{
			console.log(newMessage);

			const nowTime = new Date(Date.now());

			this.diagLog += "\r\n* ";
			this.diagLog += (nowTime.getHours());
			this.diagLog += ":";
			this.diagLog += nowTime.getMinutes();
			this.diagLog += ":";
			this.diagLog += nowTime.getSeconds();
			this.diagLog += ".";
			let milliSeconds = nowTime.getMilliseconds().toString();
			if (milliSeconds.length == 2)
			{
				this.diagLog += '0';
			}
			else if (milliSeconds.length == 1)
			{
				this.diagLog += '00';
			}
			this.diagLog += milliSeconds;
			this.diagLog += ": ";
			this.diagLog += "\r\n";

			this.diagLog += newMessage;
			this.diagLog += "\r\n";
			if (this.diagLog.length > 60000)
			{
				this.diagLog = this.diagLog.substr(this.diagLog.length - 60000);
			}
			this.homey.api.realtime('com.misol.logupdated', { 'log': this.diagLog });
		}
	}

	safeCloseBroadcastServer()
	{
		if (!this.broadcastServer || this.broadcastServerClosed)
		{
			return;
		}

		this.broadcastServerClosed = true;
		try
		{
			this.broadcastServer.close();
		}
		catch (err)
		{
			this.updateLog(`Broadcast server close error: ${err.message}`, 0);
		}
	}

	async sendLog(body)
	{
		let tries = 5;

		let logData;
		if (body.logType == "diag")
		{
			logData = this.diagLog;
		}
		else
		{
			logData = this.varToString(this.detectedGateways);
		}

		while (tries-- > 0)
		{
			try
			{
				// create reusable transporter object using the default SMTP transport
				let transporter = nodemailer.createTransport(
					{
						host: Homey.env.MAIL_HOST, //Homey.env.MAIL_HOST,
						port: 465,
						ignoreTLS: false,
						secure: true, // true for 465, false for other ports
						auth:
						{
							user: Homey.env.MAIL_USER, // generated ethereal user
							pass: Homey.env.MAIL_SECRET // generated ethereal password
						},
						tls:
						{
							// do not fail on invalid certs
							rejectUnauthorized: false
						}
					});

				// send mail with defined transport object
				let info = await transporter.sendMail(
					{
						from: '"Homey User" <' + Homey.env.MAIL_USER + '>', // sender address
						to: Homey.env.MAIL_RECIPIENT, // list of receivers
						subject: `Misol and Ecowitt (${this.homeyHash} : ${Homey.manifest.version})` + body.logType + " log", // Subject line
						text: logData // plain text body
					});

				this.updateLog("Message sent: " + info.messageId);
				// Message sent: <b658f8ca-6296-ccf4-8306-87d57a0b4321@example.com>

				// Preview only available when sending through an Ethereal account
				console.log("Preview URL: ", nodemailer.getTestMessageUrl(info));
				return this.homey.__('settings.logSent');
			}
			catch (err)
			{
				this.updateLog("Send log error: " + err.stack, 0);
			}
		}

		return (this.homey.__('settings.logSendFailed'));
	}

	// Shared pairing handlers so any driver can offer the "connect gateway by IP" step
	// when no gateway has been detected yet (e.g. broadcast discovery failed).
	// Navigation is driven from here via session.nextView(), matching Homey's normal
	// pairing procedure, rather than the client HTML calling Homey.showView()/nextView() directly.
	registerGatewayPairHandlers(session)
	{
		this.updateLog('registerGatewayPairHandlers called', 0);

		session.setHandler('get_detected_gateways', async () =>
		{
			const gateways = this.detectedGateways
				.filter(gateway => !!gateway && !!gateway.PASSKEY)
				.map(gateway =>
				({
					id: String(gateway.PASSKEY),
					stationType: this.getGatewayStationType(gateway),
					sourceIP: gateway.sourceIP ? String(gateway.sourceIP).trim() : '',
					displayName: this.getGatewayDisplayName(gateway)
				}));

			this.updateLog(`get_detected_gateways returned ${gateways.length} gateways`, 0);
			return gateways;
		});

		session.setHandler('check_detected', async () =>
		{
			this.updateLog('check_detected handler invoked', 0);
			return this.detectedGateways.length > 0;
		});

		session.setHandler('skip', async () =>
		{
			this.updateLog('skip handler invoked', 0);
			try
			{
				await session.nextView();
				this.updateLog('skip: nextView succeeded', 0);
			}
			catch (err)
			{
				this.updateLog(`skip: nextView failed: ${err.message}`, 0);
				throw err;
			}
		});

		session.setHandler('configure_gateway', async (data) =>
		{
			this.updateLog(`configure_gateway handler invoked: ${this.varToString(data)}`, 0);
			const ipAddress = (data && data.ipAddress) ? String(data.ipAddress).trim() : '';
			if (!/^\d+\.\d+\.\d+\.\d+$/.test(ipAddress))
			{
				throw new Error(this.homey.__('gatewayPair.invalidIP'));
			}

			// Push our custom server settings to the gateway directly, bypassing UDP discovery
			await this.configureGateway(ipAddress);

			// Wait for the gateway to start pushing data before letting the user continue.
			// The gateway's upload interval is set to 16s, so allow a couple of minutes overall.
			const timeoutMs = 120000;
			const pollMs = 2000;
			const start = Date.now();
			while ((Date.now() - start) < timeoutMs)
			{
				if (this.detectedGateways.length > 0)
				{
					try
					{
						await session.nextView();
						this.updateLog('configure_gateway: nextView succeeded', 0);
					}
					catch (err)
					{
						this.updateLog(`configure_gateway: nextView failed: ${err.message}`, 0);
						throw err;
					}
					return true;
				}

				await new Promise(resolve => this.homey.setTimeout(resolve, pollMs));
			}

			throw new Error(this.homey.__('gatewayPair.noDataReceived'));
		});
	}

	// Connect to a gateway over TCP and, if needed, push our custom server settings to it.
	// Used both by UDP broadcast discovery and by manual "configure by IP" requests, so
	// installations where broadcast never reaches the gateway can still be configured.
	configureGateway(ipAddress)
	{
		const existingConfiguration = this.gatewayConfigurationPromises.get(ipAddress);
		if (existingConfiguration)
		{
			return existingConfiguration;
		}

		const configuration = new Promise((resolve, reject) =>
		{
			if (!this.homeyIP)
			{
				reject(new Error('No Homey IP address found. Cannot configure gateway'));
				return;
			}

			const client = new net.Socket();
			let settled = false;

			const finish = (err, result) =>
			{
				if (settled)
				{
					return;
				}
				settled = true;
				client.destroy();
				if (err)
				{
					reject(err);
				}
				else
				{
					resolve(result);
				}
			};

			client.setTimeout(5000);

			client.connect(45000, ipAddress, () =>
			{
				// format byte array to read the custom server settings from the gateway
				let request = new Uint8Array(5);
				request[0] = 0xFF;
				request[1] = 0xFF;
				request[2] = 0x2A;
				request[3] = 0x03;
				request[4] = 0x2A + 0x03;

				this.updateLog(`TCP Connected to ${ipAddress}. Sending request for custom server settings`);
				client.write(request); //This will send the byte buffer over TCP
			});

			client.on('timeout', () =>
			{
				finish(new Error(`Timed out connecting to gateway at ${ipAddress}`));
			});

			client.on('error', (err) =>
			{
				if (err.code === 'ECONNRESET')
				{
					this.updateLog(`Gateway ${ipAddress} closed the TCP connection`);
					return;
				}

				this.updateLog(`Client error: ${err.message}`, 0);
				finish(err);
			});

			client.on('data', (data) =>
			{
				// Convert the data to a hex string of the byte array with bytes separated by a space
				let hexString = '';
				for (let i = 0; i < data.length; i++)
				{
					hexString += data[i].toString(16).padStart(2, '0');
					if (i < data.length - 1) hexString += ' ';
				}
				this.updateLog(`Received data from ${ipAddress}: ${hexString}`);

				// Validate the data to confirm it is the custom server settings
				if ((data.length > 5) && (data[0] === 0xFF) && (data[1] === 0xFF) && (data[2] === 0x2A))
				{
					// data 3 is the packet size
					let packetSize = data[3];
					let totalPacketSize = packetSize + 2;

					if (data.length < totalPacketSize)
					{
						this.updateLog(`Invalid custom server response size: expected ${totalPacketSize} bytes, got ${data.length}`, 0);
						finish(new Error('Invalid custom server response size'));
						return;
					}

					let checksumIndex = totalPacketSize - 1;
					let checksum = data[checksumIndex];
					let computedChecksum = 0;
					for (let i = 2; i < checksumIndex; i++)
					{
						computedChecksum += data[i];
					}
					computedChecksum = computedChecksum & 0xFF;

					if (checksum !== computedChecksum)
					{
						this.updateLog('Invalid custom server response checksum', 0);
						finish(new Error('Invalid custom server response checksum'));
						return;
					}

					let offset = 4;

					// data 4 is the ID size
					let idSize = data[offset++];
					if ((offset + idSize) > checksumIndex)
					{
						this.updateLog('Invalid ID size in custom server response', 0);
						finish(new Error('Invalid ID size in custom server response'));
						return;
					}

					// data 5 to 5 + idSize is the ID of the gateway in ASCII
					let gatewayID = '';
					for (let i = offset; i < offset + idSize; i++)
					{
						gatewayID += String.fromCharCode(data[i]);
					}
					offset += idSize;

					// data 5 + idSize is the password size
					if ((offset + 1) > checksumIndex)
					{
						this.updateLog('Missing password size in custom server response', 0);
						finish(new Error('Missing password size in custom server response'));
						return;
					}
					let passwordSize = data[offset++];
					if ((offset + passwordSize) > checksumIndex)
					{
						this.updateLog('Invalid password size in custom server response', 0);
						finish(new Error('Invalid password size in custom server response'));
						return;
					}

					// data 6 + idSize to 6 + idSize + passwordSize is the password of the gateway in ASCII
					let password = '';

					for (let i = offset; i < offset + passwordSize; i++)
					{
						password += String.fromCharCode(data[i]);
					}
					offset += passwordSize;

					// data 6 + idSize + passwordSize is the server address size
					if ((offset + 1) > checksumIndex)
					{
						this.updateLog('Missing server address size in custom server response', 0);
						finish(new Error('Missing server address size in custom server response'));
						return;
					}
					let serverAddressSize = data[offset++];
					if ((offset + serverAddressSize) > checksumIndex)
					{
						this.updateLog('Invalid server address size in custom server response', 0);
						finish(new Error('Invalid server address size in custom server response'));
						return;
					}

					// data 7 + idSize + passwordSize to 7 + idSize + passwordSize + serverAddressSize is the server address of the gateway in ASCII
					let serverAddress = '';
					for (let i = offset; i < offset + serverAddressSize; i++)
					{
						serverAddress += String.fromCharCode(data[i]);
					}
					offset += serverAddressSize;

					if ((offset + 6) > checksumIndex)
					{
						this.updateLog('Invalid payload size in custom server response', 0);
						finish(new Error('Invalid payload size in custom server response'));
						return;
					}

					// data 7 + idSize + passwordSize + serverAddressSize is the server port
					let port = data[offset] * 256 + data[offset + 1];
					offset += 2;

					// data 9 + idSize + passwordSize + serverAddressSize + 1 is the 2 byte interval
					let interval = (data[offset] << 8) + data[offset + 1];
					offset += 2;

					// data 11 + idSize + passwordSize + serverAddressSize + 1 is the format type
					let format = data[offset++];

					// data 12 + idSize + passwordSize + serverAddressSize + 1 is the enabled flag
					let enabled = data[offset++];

					// Report the collected settings
					this.updateLog(
						`Gateway ID: ${gatewayID}, IP: ${serverAddress}, Port: ${port}, Interval: ${interval}, Format: ${format}, Enabled: ${enabled}`
					);

					// Save the IP address in the gateway list if it's not already in there
					if (ipAddress && (ipAddress !== this.homeyIP) && !this.gateways.find(g => (g.id === gatewayID) && (g.ipAddress === ipAddress)))
					{
						this.gateways.push({
							id: gatewayID,
							ipAddress: ipAddress,
						});
					}

					let updated = false;

					// compare the gateway IP with this.homeyIP, ensure the port matches the integer of pushServerPort string, and ensure the format is 0
					if ((serverAddress !== this.homeyIP) || (port !== parseInt(this.pushServerPort, 10)) || (format !== 0) || (enabled !== 1))
					{
						updated = true;
						this.updateLog('Updating the gateway settings', 0);
						// format byte array to write the custom server settings to the gateway
						let requestPacketSize = 12 + idSize + this.homeyIP.length;
						let request = new Uint8Array(requestPacketSize + 2);
						request[0] = 0xFF;
						request[1] = 0xFF;
						request[2] = 0x2B;
						request[3] = requestPacketSize;
						request[4] = idSize;	// ID size

						// copy the gateway ID to the request
						for (let i = 0; i < idSize; i++)
						{
							request[5 + i] = data[5 + i];
						}

						request[5 + idSize] = 0;	// password size

						// copy Homey's IP address to the request as ascii bytes
						request[6 + idSize] = this.homeyIP.length;	// server address size
						for (let i = 0; i < this.homeyIP.length; i++)
						{
							request[7 + idSize + i] = this.homeyIP.charCodeAt(i);
						}

						// copy the push server port to the request as 2 bytes
						request[7 + idSize + this.homeyIP.length] = this.pushServerPort >> 8;
						request[8 + idSize + this.homeyIP.length] = this.pushServerPort & 0xFF;

						interval = 16;	// 16 seconds
						// copy the interval to the request as 2 bytes
						request[9 + idSize + this.homeyIP.length] = interval >> 8; // updated to use this.homeyIP.length
						request[10 + idSize + this.homeyIP.length] = interval & 0xFF; // updated to use this.homeyIP.length

						// Set the format to 0
						request[11 + idSize + this.homeyIP.length] = 0; // updated to use this.homeyIP.length

						// Enable the custom server
						request[12 + idSize + this.homeyIP.length] = 1; // updated to use this.homeyIP.length

						// Compute the checksum which is the sum of all the bytes from 2 to packetSize
						let checksum = 0;
						for (let i = 2; i < requestPacketSize + 1; i++)
						{
							checksum += request[i];
						}
						request[requestPacketSize + 1] = checksum & 0xFF;

						const requestHex = Array.from(request, b => b.toString(16).padStart(2, '0')).join(' ');
						this.updateLog(
							`Sending custom server setup to ${ipAddress}: ID: ${gatewayID || '(empty)'}, IP: ${this.homeyIP}, Port: ${this.pushServerPort}, Interval: ${interval}, Format: 0, Enabled: 1, Packet: ${requestHex}`
						);

						client.write(request);
					}
					else
					{
						this.updateLog(`Gateway settings already match Homey for ${ipAddress}. No custom server update sent.`);
					}

					finish(null, { ipAddress, gatewayID, updated });
				}
			});

			client.on('close', () =>
			{
				this.updateLog('Connection closed');
				finish(new Error(`Connection to ${ipAddress} closed before settings were confirmed`));
			});
		});

		this.gatewayConfigurationPromises.set(ipAddress, configuration);
		const clearConfiguration = () =>
		{
			if (this.gatewayConfigurationPromises.get(ipAddress) === configuration)
			{
				this.gatewayConfigurationPromises.delete(ipAddress);
			}
		};
		configuration.then(clearConfiguration, clearConfiguration);
		return configuration;
	}

	createBroadcastServer()
	{
		if (!this.homeyIP)
		{
			this.updateLog("No Homey IP address found. Broadcast server not started", 0);
			return;
		}

		function sendBroadcast(appInstance)
		{
			if (appInstance.homey.settings.get('autoConfigEnabled'))
			{
				appInstance.updateLog(`Sending Broadcast`);
				let request = new Uint8Array(6);
				request[0] = 0xFF;
				request[1] = 0xFF;
				request[2] = 0x12;
				request[3] = 0x00;
				request[4] = 0x04;
				request[5] = 0x12 + 0x04; // Checksum

				// Send to limited broadcast and subnet /24 broadcast to improve gateway discovery.
				appInstance.broadcastServer.send(request, 46000, '255.255.255.255');
				if ((typeof appInstance.homeyIP === 'string') && /^\d+\.\d+\.\d+\.\d+$/.test(appInstance.homeyIP))
				{
					let ipParts = appInstance.homeyIP.split('.');
					let subnetBroadcast = `${ipParts[0]}.${ipParts[1]}.${ipParts[2]}.255`;
					if (subnetBroadcast !== '255.255.255.255')
					{
						appInstance.broadcastServer.send(request, 46000, subnetBroadcast);
					}
				}
				appInstance.homey.setTimeout(() =>
				{
					sendBroadcast(appInstance);
				}, 60000);
			}
		}

		// Create a server to listen for data from gateways
		this.broadcastServer = dgram.createSocket('udp4');
		this.broadcastServerClosed = false;

		this.broadcastServer.on('error', (err) =>
		{
			this.updateLog(`server error:\n${err.stack}`, 0);
			this.safeCloseBroadcastServer();
		});

		this.broadcastServer.on('listening', () =>
		{
			try
			{
				const address = this.broadcastServer.address();
				this.homey.app.updateLog(`Broadcast server listening ${address.address}:${address.port}`);

				this.homey.setTimeout(() =>
				{
					sendBroadcast(this);
				}, 15000);
			}
			catch (err)
			{
				this.updateLog(`Error getting address: ${err.message}`, 0);
				this.safeCloseBroadcastServer();
				return;
			}
		});

		this.broadcastServer.on('message', (msg, rinfo) =>
		{
			// Convert the message to a string with non-printable characters as \hex values
			let formattedMsg = '';
			for (let i = 0; i < msg.length; i++)
			{
				const charCode = msg[i];
				if (charCode >= 32 && charCode <= 126)
				{
					// Printable characters (ASCII range 32-126)
					formattedMsg += String.fromCharCode(charCode);
				}
				else
				{
					// Non-printable characters
					formattedMsg += `\\${charCode.toString(16).padStart(2, '0')}`;
					if (i < msg.length - 1)
					{
						formattedMsg += ' ';
					}
				}
			}

			this.updateLog(`server got: "${formattedMsg}" from ${rinfo.address}:${rinfo.port}`);

			// Convert the message to a byte array

			const byteArray = new Uint8Array(msg);

			// Our own broadcast request looping back (confirms the socket can send/receive, not a gateway reply)
			if ((rinfo.address === this.homeyIP)
				&& (byteArray.length === 6)
				&& (byteArray[0] === 0xFF) && (byteArray[1] === 0xFF) && (byteArray[2] === 0x12)
				&& (byteArray[3] === 0x00) && (byteArray[4] === 0x04) && (byteArray[5] === (0x12 + 0x04))
			)
			{
				this.updateLog('Own discovery broadcast echoed back - broadcast socket is working');
				return;
			}

			// Validate the message to confirm it is from a hub
			if ((byteArray.length >= 15) && (byteArray[0] === 0xFF) && (byteArray[1] == 0xFF) && (byteArray[2] === 0x12))
			{
				// byteArray 3 and 4 are the length of the message
				let length = byteArray[3] * 256 + byteArray[4];
				const packetSizeOptionA = length + 2;
				const packetSizeOptionB = length + 3;
				let packetSize = 0;
				let checksumValid = false;

				if (byteArray.length >= packetSizeOptionA)
				{
					let receivedChecksumA = byteArray[packetSizeOptionA - 1];
					let computedChecksumA = 0;
					for (let i = 2; i < packetSizeOptionA - 1; i++)
					{
						computedChecksumA += byteArray[i];
					}
					if (receivedChecksumA === (computedChecksumA & 0xFF))
					{
						packetSize = packetSizeOptionA;
						checksumValid = true;
					}
				}

				if (!checksumValid && byteArray.length >= packetSizeOptionB)
				{
					let receivedChecksumB = byteArray[packetSizeOptionB - 1];
					let computedChecksumB = 0;
					for (let i = 2; i < packetSizeOptionB - 1; i++)
					{
						computedChecksumB += byteArray[i];
					}
					if (receivedChecksumB === (computedChecksumB & 0xFF))
					{
						packetSize = packetSizeOptionB;
						checksumValid = true;
					}
				}

				if (!checksumValid)
				{
					this.updateLog('Ignoring discovery packet with invalid checksum', 1);
					return;
				}

				// byteArray 5 to 11 is the MAC address of the hub
				let macAddress = '';
				for (let i = 5; i < 11; i++)
				{
					macAddress += byteArray[i].toString(16).padStart(2, '0');
				}

				// byteArray 12 to 15 is the IP address of the hub
				let ipAddress = '';
				for (let i = 11; i < 15; i++)
				{
					ipAddress += byteArray[i];
					if (i < 14)
					{
						ipAddress += '.';
					}
				}

				this.updateLog(`Gateway: ${macAddress} on IP: ${ipAddress}`);

				this.configureGateway(ipAddress).catch(this.logError);
			}
		});

		this.broadcastServer.bind(46000, () =>
		{
			this.updateLog(`Broadcast server bind to port 46000. Setting broadcast...`);
			try
			{
				this.broadcastServer.setBroadcast(true);
			}
			catch (err)
			{
				this.updateLog(`Error setting broadcast: ${err.message}`, 0);
				this.safeCloseBroadcastServer();
				return;
			}

			this.updateLog(`Broadcast server ready to receive data`);
		});

	}

	async getIOTDevices(gatewayIP)
	{
		if (!gatewayIP)
		{
			this.updateLog("Gateway IP is not set", 0);
			return;
		}

		// make the HTTP request using a promise
		return new Promise((resolve, reject) =>
		{
			http.request({
				hostname: gatewayIP,
				port: 80,
				path: '/get_iot_device_list',
				method: 'GET'
			}, (res) =>
			{
				let data = '';

				res.on('data', (chunk) =>
				{
					data += chunk;
				});

				res.on('end', () =>
				{
					try
					{
						if (res.statusCode < 200 || res.statusCode >= 300)
						{
							throw new Error(`HTTP ${res.statusCode}: ${data.trim() || 'empty response'}`);
						}

						if (data.trimStart().startsWith('<'))
						{
							throw new Error(`HTTP response was not JSON from gateway ${gatewayIP}`);
						}

						const deviceList = JSON.parse(data);
						if (!deviceList || !Array.isArray(deviceList.command))
						{
							throw new Error('IOT Device List response is missing the command array');
						}

						// Add the gatewayIP to each device
						deviceList.command.forEach(device =>
						{
							device.gatewayIP = gatewayIP;
						});

						this.updateLog(`IOT Device List: ${JSON.stringify(deviceList)}`);
						resolve(deviceList);
					}
					catch (err)
					{
						this.updateLog(`Error parsing IOT Device List: ${err.message}`, 0);
						reject(err);
					}
				});
			}).on('error', (err) =>
			{
				this.updateLog(`Error fetching IOT Device List: ${err.message}`, 0);
				reject(err);
			}).end();
		});
	}

	async getIOTDeviceList()
	{
		const validGateways = this.gateways.filter(gateway => gateway && gateway.ipAddress);
		const devicePromises = validGateways.map(async gateway =>
		{
			try
			{
				const devices = await this.getIOTDevices(gateway.ipAddress);
				return devices;
			} catch (err)
			{
				this.updateLog(`Error getting IOT Device List for ${gateway.ipAddress}: ${err.message}`, 0);
				return null; // or some error indicator
			}
		});

		const results = await Promise.allSettled(devicePromises);
		const deviceList = results
			.filter(result => result.status === 'fulfilled' && Array.isArray(result.value?.command))
			.map(result => result.value);

		return deviceList;
	}

	async getIOTDeviceStatus(address, model, id)
	{
		if (!address || !model || !id)
		{
			this.updateLog("Invalid parameters", 0);
			return;
		}

		// make the HTTP request using a promise
		return new Promise((resolve, reject) =>
		{
			const body = {
				command: [
					{
						cmd: "read_device",
						model,
						id
					}
				]
			}

			const postData = JSON.stringify(body);
			const req = http.request({
				hostname: address,
				port: 80,
				path: '/parse_quick_cmd_iot',
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'Content-Length': Buffer.byteLength(postData)
				}
			}, (res) =>
			{
				let data = '';

				res.on('data', (chunk) =>
				{
					data += chunk;
				});

				res.on('end', () =>
				{
					try
					{
						if (res.statusCode < 200 || res.statusCode >= 300)
						{
							throw new Error(`HTTP ${res.statusCode}: ${data.trim() || 'empty response'}`);
						}

						if (data.trimStart().startsWith('<'))
						{
							throw new Error(`HTTP response was not JSON from device ${address}`);
						}

						const status = JSON.parse(data);
						this.updateLog(`IOT Device Status: ${JSON.stringify(status)}`);
						resolve(status);
					}
					catch (err)
					{
						this.updateLog(`Error parsing IOT Device Status: ${err.message}`, 0);
						reject(err);
					}
				});
			});

			req.on('error', (err) =>
			{
				this.updateLog(`Error fetching IOT Device Status: ${err.message}`, 0);
				reject(err);
			});

			req.write(postData);
			req.end();
		});
	}

	async setIOTDeviceOnOff(address, model, id, value)
	{
		if (!address || !model || !id)
		{
			this.updateLog("Invalid parameters", 0);
			return;
		}

		// make the HTTP request using a promise
		return new Promise((resolve, reject) =>
		{
			const commandValue = value ? 1 : 0;
			let body = {};

			if (value)
			{
				body = {
					command: [
						{
							cmd: "quick_run",
							model,
							id,
							value: commandValue,
							on_type: 0,
							off_type: 0,
							always_on: 1,
							on_time: 0,
							off_time: 0,
							val_type: 0,
							val: 0
						}
					]
				}
			}
			else
			{
				body = {
					command: [
						{
							cmd: "quick_stop",
							model,
							id
						}
					]
				}
			}
			const postData = JSON.stringify(body);

			this.updateLog(`POST { path: 'parse_quick_cmd_iot', postData: ${postData} }`);
			const req = http.request({
				hostname: address,
				port: 80,
				path: '/parse_quick_cmd_iot',
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'Content-Length': Buffer.byteLength(postData)
				}
			}, (res) =>
			{
				let data = '';

				res.on('data', (chunk) =>
				{
					data += chunk;
				});

				res.on('end', () =>
				{
					try
					{
						const trimmedData = data.trim();
						let parsedData = trimmedData;

						if (trimmedData)
						{
							try
							{
								parsedData = JSON.parse(trimmedData);
							}
							catch (parseError)
							{
								parsedData = trimmedData;
							}
						}

						this.updateLog(`IOT Device Command Response: ${typeof parsedData === 'string' ? parsedData : JSON.stringify(parsedData)}`);

						if (res.statusCode >= 400)
						{
							reject(new Error(`HTTP ${res.statusCode}: ${trimmedData || 'empty response'}`));
							return;
						}

						if (parsedData && typeof parsedData === 'object')
						{
							const errorCode = Number.parseInt(parsedData.errcode ?? parsedData.error_code ?? parsedData.code, 10);
							const errorMessage = parsedData.msg || parsedData.message || parsedData.error || parsedData.reason;

							if (Number.isFinite(errorCode) && errorCode !== 0)
							{
								reject(new Error(errorMessage || `Gateway command failed with code ${errorCode}`));
								return;
							}
						}
						else if (typeof parsedData === 'string')
						{
							const normalizedResponse = parsedData.toLowerCase();
							if (normalizedResponse.includes('error') || normalizedResponse.includes('fail'))
							{
								reject(new Error(parsedData));
								return;
							}
						}

						resolve(parsedData);
					}
					catch (err)
					{
						this.updateLog(`Error handling IOT Device Command Response: ${err.message}`, 0);
						reject(err);
					}
				});
			});

			req.on('error', (err) =>
			{
				this.updateLog(`Error fetching IOT Device Status: ${err.message}`, 0);
				reject(err);
			});

			req.write(postData);
			req.end();
		});
	}
}

module.exports = MyApp;