'use strict';

var argscheck = require('cordova/argscheck'),
utils = require('cordova/utils'),
exec = require('cordova/exec');

var Bugsee = function() {
	this.serviceName = "Bugsee";
}

Bugsee.prototype.launch = function(token, options) {
	if (token) {
        var params = [token];
        if (options)
               params.push(options);
        exec(function(){}, function(){}, this.serviceName, "launch", params);
	} else {
		var errorString = "Token is required.";
		if (failureCallback) {
			failureCallback(errorString);
		} else {
			console.error(errorString);
		}
	}
};

Bugsee.prototype.showReportDialog = function(summary, description, severity) {
	exec(function(){}, function(){}, this.serviceName, "showReportDialog", arguments);
};

Bugsee.prototype.upload = function(summary, description, severity) {
	exec(function(){}, function(){}, this.serviceName, "upload", arguments);
};

Bugsee.prototype.event = function(name, params) {
	exec(function(){}, function(){}, this.serviceName, "event", arguments);
};

Bugsee.prototype.trace = function(name, value) {
	exec(function(){}, function(){}, this.serviceName, "trace", arguments);
};

Bugsee.prototype.pause = function() {
    exec(function(){}, function(){}, this.serviceName, "pause", [ ]);
};

Bugsee.prototype.resume = function() {
    exec(function(){}, function(){}, this.serviceName, "resume", [ ]);
};

Bugsee.prototype.log = function(message, level, timestamp) {
    var params = [message];
    if (level)
            params.push(level);
    if (timestamp)
            params.push(timestamp.getTime());
    exec(function(){}, function(){}, this.serviceName, "log", params);
};


Bugsee.prototype.LogLevel = {
               Low: 0,
               Error: 1,
               Warning: 2,
               Info: 3,
               Debug: 4,
               Verbose: 5
};

Bugsee.prototype.Options = {
               ShakeToReport: "ShakeToReport",
               ScreenshotToReport: "ScreenshotToReport",
               CrashReport: "CrashReport",
               MaxRecordingTime: "MaxRecordingTime"

};

module.exports = new Bugsee();
