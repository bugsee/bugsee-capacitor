'use strict';

var argscheck = require('cordova/argscheck'),
utils = require('cordova/utils'),
exec = require('cordova/exec');

var Bugsee = function() {
	this.serviceName = "Bugsee";
}

Bugsee.prototype.launch = function(token, options) {
	if (token) {
		exec(function(){}, function(){}, this.serviceName, "launch", [ token, options ]);
	} else {
		var errorString = "Token is required.";
		if (failureCallback) {
			failureCallback(errorString);
		} else {
			console.error(errorString);
		}
	}
};

Bugsee.prototype.showReportController = function(summary, description, severity) {
	exec(function(){}, function(){}, this.serviceName, "showReportController", [ summary, description, severity ]);
};

Bugsee.prototype.uploadWithSummary = function(summary, description, severity) {
	exec(function(){}, function(){}, this.serviceName, "uploadWithSummary", [ summary, description, severity ]);
};

Bugsee.prototype.registerEvent = function(name, params) {
	exec(function(){}, function(){}, this.serviceName, "registerEvent", [ name, params ]);
};

Bugsee.prototype.traceKey = function(name, value) {
	exec(function(){}, function(){}, this.serviceName, "traceKey", [ name, value ]);
};

Bugsee.prototype.assert = function(condition, summary, description) {
	if (!condition)
		exec(function(){}, function(){}, this.serviceName, "reportAssert", [ summary, description ]);
};

module.exports = new Bugsee();
