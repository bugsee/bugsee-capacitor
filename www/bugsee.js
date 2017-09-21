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
	var params = [];
	if (summary) params.push(summary);
	if (description) params.push(description);
	if (severity) params.push(severity);
	exec(function(){}, function(){}, this.serviceName, "showReportDialog", params);
};

Bugsee.prototype.upload = function(summary, description, severity) {
	exec(function(){}, function(){}, this.serviceName, "upload", [summary, description, severity]);
};

Bugsee.prototype.event = function(name, params) {
    var _params = [name];
    if (params)
        _params.push(params);
	exec(function(){}, function(){}, this.serviceName, "event", _params);
};

Bugsee.prototype.trace = function(name, value) {
	exec(function(){}, function(){}, this.serviceName, "trace", [name, value]);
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

Bugsee.prototype.registerTopView = function(topViewName) {
    exec(function(){}, function(){}, this.serviceName, "trace", ["___cordovaview", topViewName]);
};

Bugsee.prototype.LogLevel = {
               None: 0,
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

Bugsee.prototype.Severity = {
			    Low : 1,
			    Medium: 2,
			    High: 3,
			    Critical: 4,
			    Blocker: 5
};

var bugseeInstance = module.exports = new Bugsee();

window.onerror = function(msg, filename, lineno, colno, error) {
    var message;

    if (error && error.stack) {
        message = decodeURIComponent(error.stack);
    } else {
        message = decodeURIComponent(msg + "\n" + filename + ":" + lineno)
    }

    bugseeInstance.log(message, bugseeInstance.LogLevel.Warning);
};

