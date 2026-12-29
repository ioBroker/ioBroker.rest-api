// Loads the API from the build output without js-controller, for the unit tests
const Module = require('node:module');

// @iobroker/adapter-core ends the process when it finds no js-controller, as in the unit tests of CI.
// rest-api and socket-classes take only commonTools from it.
const adapterCore = {
    commonTools: {
        pattern2RegEx: pattern => `^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`,
        zipFiles: () => {
            throw new Error('not available in the unit tests');
        },
    },
};
const originalLoad = Module._load;
Module._load = function (request, ...args) {
    return request === '@iobroker/adapter-core' ? adapterCore : originalLoad.call(this, request, ...args);
};
let SwaggerUI;
try {
    SwaggerUI = require('../../build/lib/rest-api').default;
} finally {
    Module._load = originalLoad;
}

module.exports = SwaggerUI;
