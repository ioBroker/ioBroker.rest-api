import type { Server as HttpServer } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import type { Http2SecureServer } from 'node:http2';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import swaggerUi from 'swagger-ui-express';
import YAML from 'yamljs';
import bodyParser from 'body-parser';
import axios from 'axios';
import cors from 'cors';
import multer from 'multer';
import type { Express, NextFunction, Response, Request } from 'express';

import { commonTools } from '@iobroker/adapter-core';
import { SecondFactor, UserSessionCheck } from '@iobroker/webserver';
import { SocketCommandsAdmin as CommandsAdmin, SocketCommands as CommandsCommon } from '@iobroker/socket-classes';
import { COMMANDS_PERMISSIONS } from '@iobroker/socket-classes/build/lib/socketCommands';
import type { CommandsPermissions } from '@iobroker/types/build/types';

import { getUserOptions } from './api/controllers/common';
import { getParamNames, DEFAULT_VALUES } from './common';
import type { RequestExt, RestApiAdapter, RestApiAdapterConfig, SubscribeMethod, Swagger } from './types';

const pattern2RegEx = commonTools.pattern2RegEx;

const WEB_EXTENSION_PREFIX = 'rest-api/';

function parseQuery(_url: string): Record<string, any> {
    let url;
    try {
        url = decodeURI(_url);
    } catch {
        url = _url;
    }
    const pos = url.indexOf('?');
    const values: Record<string, any> = {};
    if (pos !== -1) {
        const arr = url.substring(pos + 1).split('&');
        url = url.substring(0, pos);

        for (let i = 0; i < arr.length; i++) {
            // split only on the first '=' so values containing '=' (e.g. base64 padding) are not truncated
            const eqPos = arr[i].indexOf('=');
            const parts = eqPos === -1 ? [arr[i]] : [arr[i].substring(0, eqPos), arr[i].substring(eqPos + 1)];
            try {
                values[parts[0].trim()] =
                    parts[1] === undefined ? null : decodeURIComponent(`${parts[1]}`.replace(/\+/g, '%20'));
            } catch {
                console.error(`Unable to parse ${url}`);
                values[parts[0].trim()] = `${parts[1]}`.replace(/\+/g, '%20');
            }
        }

        // Default value for wait
        if (values.timeout === null) {
            values.timeout = 2000;
        }
    }

    return values;
}

// copied from here: https://github.com/component/escape-html/blob/master/index.js
const matchHtmlRegExp = /["'&<>]/;
function escapeHtml(string: string): string {
    const str = `${string}`;
    const match = matchHtmlRegExp.exec(str);

    if (!match) {
        return str;
    }

    let escape;
    let html = '';
    let index: number;
    let lastIndex = 0;

    for (index = match.index; index < str.length; index++) {
        switch (str.charCodeAt(index)) {
            case 34: // "
                escape = '&quot;';
                break;
            case 38: // &
                escape = '&amp;';
                break;
            case 39: // '
                escape = '&#39;';
                break;
            case 60: // <
                escape = '&lt;';
                break;
            case 62: // >
                escape = '&gt;';
                break;
            default:
                continue;
        }

        if (lastIndex !== index) {
            html += str.substring(lastIndex, index);
        }

        lastIndex = index + 1;
        html += escape;
    }

    return lastIndex !== index ? html + str.substring(lastIndex, index) : html;
}

function decorateLogFile(fileName: string | null, text?: string): string {
    const prefix =
        '<html><head>' +
        '<style>\n' +
        '   table {' +
        '       font-family: monospace;\n' +
        '       font-size: 14px;\n' +
        '   }\n' +
        '   .info {\n' +
        '       background: white;' +
        '   }\n' +
        '   .type {\n' +
        '       font-weight: bold;' +
        '   }\n' +
        '   .silly {\n' +
        '       background: #b3b3b3;' +
        '   }\n' +
        '   .debug {\n' +
        '       background: lightgray;' +
        '   }\n' +
        '   .warn {\n' +
        '       background: #ffdb75;' +
        '       color: white;' +
        '   }\n' +
        '   .error {\n' +
        '       background: #ff6a5b;' +
        '   }\n' +
        '</style>\n' +
        '<script>\n' +
        'function decorate (line) {\n' +
        '   var className = "info";\n' +
        '   line = line.replace(/\\x1B\\[39m/g, "</span>");\n' +
        '   if (line.indexOf("[32m") !== -1) {\n' +
        '       className = "info";\n' +
        '       line = line.replace(/\\x1B\\[32m/g, "<span class=\\"type\\">");\n' +
        '   } else \n' +
        '   if (line.indexOf("[34m") !== -1) {\n' +
        '       className = "debug";\n' +
        '       line = line.replace(/\\x1B\\[34m/g, "<span class=\\"type\\">");\n' +
        '   } else \n' +
        '   if (line.indexOf("[33m") !== -1) {\n' +
        '       className = "warn";\n' +
        '       line = line.replace(/\\x1B\\[33m/g, "<span class=\\"type\\">");\n' +
        '   } else \n' +
        '   if (line.indexOf("[31m") !== -1) {\n' +
        '       className = "error";\n' +
        '       line = line.replace(/\\x1B\\[31m/g, "<span class=\\"type\\">");\n' +
        '   } else \n' +
        '   if (line.indexOf("[35m") !== -1) {\n' +
        '       className = "silly";\n' +
        '       line = line.replace(/\\x1B\\[35m/g, "<span class=\\"type\\">");\n' +
        '   } else {\n' +
        '   }\n' +
        '   return "<tr class=\\"" + className + "\\"><td>" + line + "</td></tr>";\n' +
        '}\n' +
        'document.addEventListener("DOMContentLoaded", function () { \n' +
        '  var text = document.body.innerHTML;\n' +
        '  var lines = text.split("\\n");\n' +
        '  text = "<table>";\n' +
        '  for (var i = 0; i < lines.length; i++) {\n' +
        '       if (lines[i]) text += decorate(lines[i]);\n' +
        '  }\n' +
        '  text += "</table>";\n' +
        '  document.body.innerHTML = text;\n' +
        '  window.scrollTo(0,document.body.scrollHeight);\n' +
        '});\n' +
        '</script>\n</head>\n<body>\n';
    const suffix = '</body></html>';
    const log = text || fs.readFileSync(fileName!).toString();
    return prefix + log + suffix;
}

function removeTextFromFile(fileName: string, start: string, end: string): string {
    const file = fs.readFileSync(fileName).toString('utf8').split('\n');
    // find <!-- START -->
    const newFile = [];
    let foundStart = false;
    let foundEnd = false;
    for (let f = 0; f < file.length; f++) {
        if (!foundStart && file[f].includes(start)) {
            foundStart = true;
            continue;
        } else if (file[f].includes(end)) {
            foundEnd = true;
            continue;
        }
        if (!foundStart || foundEnd) {
            newFile.push(file[f]);
        }
    }
    return newFile.join('\n');
}

interface Task {
    id: string;
    regEx?: RegExp;
    delta?: number;
    onchange?: boolean;
    val?: ioBroker.StateValue;
}

/** A request that waits for the acknowledgement of the state it has written */
interface WaitingRequest {
    id: string;
    val: ioBroker.State;
    res: Response;
    timeout: number;
    timer?: ioBroker.Timeout;
}

interface TaskStore {
    state: Task[];
    object: Task[];
    urlHook: string;
    polling: boolean;
    timeout: number;
    ts: number;
    errors?: number;
    queue?: { ts: number; data: string }[];
    promise?: {
        resolve: ((result?: string) => void) | undefined;
        timer: ioBroker.Timeout | undefined;
    };
}

/**
 * SwaggerUI class
 *
 * From settings used only secure, auth and crossDomain
 *
 * @param _ignore not used in this web extension
 * @param webSettings settings of the web server, like <pre><code>{secure: settings.secure, port: settings.port}</code></pre>
 * @param adapter web adapter object
 * @param instanceSettings instance object with common and native
 * @param app express application
 * @param callback called when the engine is initialized
 * @returns object instance
 */
export default class SwaggerUI {
    /** web reloads the extension in place on a change of its settings, see `unload()` */
    readonly supportsHotReload = true;
    private _waitFor: WaitingRequest[] = [];
    /**
     * How many holders need the subscription of a state or an object, by `state:ID` or `object:ID`: every web hook
     * and polling connection for each of its IDs or patterns, and every request waiting for an acknowledgement.
     * js-controller keeps one subscription per pattern, so it is unsubscribed only when the last holder lets go.
     */
    private readonly subscriptionHolders = new Map<string, number>();
    private readonly app: Express;
    private readonly readyPromise: Promise<void>;
    private readonly adapter: RestApiAdapter;
    private readonly secondFactor: SecondFactor;
    private readonly userSession: UserSessionCheck;
    private config: RestApiAdapterConfig;
    private readonly namespace: string;
    private subscribes: Record<string, TaskStore> = {};
    private checkInterval: ioBroker.Interval | null = null;
    private readonly extension: boolean;
    private readonly routerPrefix: string;
    private gcInterval: ioBroker.Interval | null = null;
    private commands: CommandsCommon | CommandsAdmin;
    private readonly defaultUser: `system.user.${string}`;
    private adminAcl: ioBroker.PermissionSet | undefined;

    constructor(
        server: HttpServer | HttpsServer | Http2SecureServer,
        webSettings: {
            secure: boolean;
            port: number | string;
            defaultUser?: `system.user.${string}`;
            auth?: boolean;
            language?: ioBroker.Languages;
        },
        adapter: RestApiAdapter,
        instanceSettings: ioBroker.InstanceObject | null,
        app: Express,
    ) {
        this.app = app;
        this.adapter = adapter;
        this.secondFactor = new SecondFactor(adapter);
        this.userSession = new UserSessionCheck(adapter);
        this.config = instanceSettings ? (instanceSettings.native as RestApiAdapterConfig) : adapter.config;
        this.namespace = instanceSettings
            ? instanceSettings._id.substring('system.adapter.'.length)
            : this.adapter.namespace;
        this.extension = !!instanceSettings;
        this.routerPrefix = this.extension ? `/${WEB_EXTENSION_PREFIX}` : '/';
        this.commands = this.adapter.config.noAdminCommands ? new CommandsCommon(adapter) : new CommandsAdmin(adapter);

        this.config.defaultUser = this.extension
            ? this.config.defaultUser
            : this.config.defaultUser || 'system.user.admin';

        this.config.checkInterval =
            this.config.checkInterval === undefined ? 20000 : parseInt(this.config.checkInterval as string, 10);
        if (this.config.checkInterval && this.config.checkInterval < 5000) {
            this.config.checkInterval = 5000;
        }

        this.config.hookTimeout = parseInt(this.config.hookTimeout as string, 10) || 3000;
        if (this.config.hookTimeout && this.config.hookTimeout < 50) {
            this.config.hookTimeout = 50;
        }

        if (this.config.onlyAllowWhenUserIsOwner === undefined) {
            this.config.onlyAllowWhenUserIsOwner = false;
        }

        if (!this.config.defaultUser?.startsWith('system.user.')) {
            this.defaultUser = `system.user.${this.config.defaultUser || 'admin'}`;
        } else {
            this.defaultUser = this.config.defaultUser;
        }

        this.adapter.WEB_EXTENSION_PREFIX = WEB_EXTENSION_PREFIX.replace('/', '');
        // enable cors only if standalone
        if (!instanceSettings) {
            this.app.use(cors());
        }

        const aclPromise = this.adapter
            .calculatePermissionsAsync('system.user.admin', COMMANDS_PERMISSIONS as CommandsPermissions)
            .then((_acl: ioBroker.PermissionSet) => (this.adminAcl = _acl));

        this.readyPromise = new Promise<void>(resolve => aclPromise.then(() => this.init(resolve)));
    }

    ready(): Promise<void> {
        return this.readyPromise;
    }

    private init(readyCallback: () => void): void {
        const jsonParser = bodyParser.json({
            limit: '100mb',
        });
        const rawParser = bodyParser.raw({
            limit: '100mb',
        });

        this.app.use((req, res, next) => {
            if (req.url.startsWith('/name')) {
                // User can ask server if authentication enabled
                res.setHeader('Content-Type', 'plain/text');
                res.send(this.namespace);
            } else if (req.method !== 'GET' && req.url.startsWith('/v1/binary/')) {
                rawParser(req, res, next);
            } else {
                jsonParser(req, res, next);
            }
        });

        const _options: {
            appRoot: string;
            swaggerFile: string;
        } = {
            appRoot: __dirname,
            // prepare YAML
            swaggerFile: `${__dirname}/api/swagger/swagger.yaml`,
        };

        if (this.adapter.config.noCommands) {
            const newText = removeTextFromFile(_options.swaggerFile, '# commands start', '# commands stop');

            _options.swaggerFile = `${__dirname}/api/swagger/swaggerEdited.yaml`;
            if (
                !fs.existsSync(_options.swaggerFile) ||
                fs.readFileSync(_options.swaggerFile).toString('utf8') !== newText
            ) {
                fs.writeFileSync(_options.swaggerFile, newText);
            }
        } else if (this.adapter.config.noAdminCommands) {
            const newText = removeTextFromFile(_options.swaggerFile, '# admin commands start', '# admin commands end');
            _options.swaggerFile = `${__dirname}/api/swagger/swaggerEdited.yaml`;
            if (
                !fs.existsSync(_options.swaggerFile) ||
                fs.readFileSync(_options.swaggerFile).toString('utf8') !== newText
            ) {
                fs.writeFileSync(_options.swaggerFile, newText);
            }
        }

        // Path prefix added by a reverse proxy in front of this instance (e.g. "/rest-api"), normalized to "" or "/path"
        const reversePath = (this.config.reversePath || '').trim().replace(/^\/+|\/+$/g, '');
        const publicPrefix = `${reversePath ? `/${reversePath}` : ''}${this.routerPrefix}`;

        const swaggerDocument = YAML.load(_options.swaggerFile);
        // basePath is only used by Swagger UI to build the request URLs. Express routes are bound via routerPrefix.
        swaggerDocument.basePath = `${publicPrefix}v1`;
        const that = this;

        if (!this.config.noUI) {
            this.app.get(`${this.routerPrefix}api-docs/swagger.json`, (_req, res) => res.json(swaggerDocument));

            const options = {
                customCss: '.swagger-ui .topbar { background-color: #4dabf5; }',
            };
            // show WEB CSS and so on
            this.app.use(
                `${this.routerPrefix}api-doc/`,
                ...(swaggerUi.serve as unknown as any[]),
                swaggerUi.setup(swaggerDocument, options) as any,
            );
            this.app.get(this.routerPrefix, (_req, res) => res.redirect(`${publicPrefix}api-doc/`));
        }

        this.app.get('/favicon.ico', (_req, res) => {
            res.set('Content-Type', 'image/x-icon');
            res.send(fs.readFileSync(`${__dirname}/../build/img/favicon.ico`));
        });

        // authenticate
        this.app.use(`${this.routerPrefix}v1/:param`, (req: Request, res: Response, next: NextFunction): void => {
            void this.isAuthenticated(req as RequestExt, res).then(authenticated => {
                if (authenticated) {
                    (req as RequestExt)._adapter = this.adapter;
                    (req as RequestExt)._swaggerObject = this;
                    next();
                }
            });
        });

        this.app.get(`${this.routerPrefix}v1/polling`, (req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            const ip: string =
                (req.query.sid as string) ||
                (req.headers['x-forwarded-for'] as string) ||
                req.socket.remoteAddress ||
                '';
            const urlHash = crypto.createHash('md5').update(ip).digest('hex');

            let item = this.subscribes[urlHash];

            this.startGC();

            if (req.query.check === 'true' || req.query.connect === 'true' || req.query.connect === '') {
                if (!item) {
                    this.adapter.log.debug(`[${ip}] Initiate connection`);
                    this.subscribes[urlHash] = {
                        state: [],
                        object: [],
                        urlHook: ip,
                        polling: true,
                        timeout: parseInt(req.query.timeout as string, 10) || 30000,
                        ts: Date.now(),
                    };
                    item = this.subscribes[urlHash];
                } else if (req.query.timeout) {
                    item.timeout = parseInt(req.query.timeout as string, 10);
                }
                if (item.timeout < 1000) {
                    item.timeout = 1000;
                } else if (item.timeout > 60000) {
                    item.timeout = 60000;
                }
                return res.end('_');
            }
            if (!item) {
                this.subscribes[urlHash] = {
                    state: [],
                    object: [],
                    urlHook: ip,
                    polling: true,
                    timeout: parseInt(req.query.timeout as string, 10) || 30000,
                    ts: Date.now(),
                };
                item = this.subscribes[urlHash];
            } else {
                item.ts = Date.now();
            }

            // If some data wait to be sent
            if (item.queue?.length) {
                // delete too old entries
                const now = Date.now();
                for (let d = item.queue.length - 1; d >= 0; d--) {
                    if (now - item.queue[d].ts > 3000) {
                        that.adapter.log.debug(`[${item.urlHook}] Data update was too old and ignored`);
                        item.queue.splice(0, d + 1);
                        break;
                    }
                }
                if (item.queue.length) {
                    const chunk = item.queue.shift();
                    res.end(chunk!.data);
                    return;
                }
            }

            void new Promise<void | string>(resolve => {
                item.promise = {
                    resolve,
                    timer: this.adapter.setTimeout(
                        () => {
                            if (item.promise) {
                                // could never happen
                                item.promise.timer = undefined;
                            }
                            resolve();
                        },
                        item ? item.timeout : 30000,
                    ),
                };
            }).then(data => {
                if (item.promise) {
                    if (item.promise.timer) {
                        this.adapter.clearTimeout(item.promise.timer);
                        item.promise.timer = undefined;
                    }
                    item.promise.resolve = undefined;
                    item.promise = undefined;
                } else {
                    this.adapter.log.warn(`[${item?.urlHook}]Connection was aborted`);
                }
                if (!res.writableEnded) {
                    res.end(data);
                }
            });

            req.on('error', error => {
                if (!error.message.includes('aborted')) {
                    this.adapter.log.warn(`[${item?.urlHook}]Error in polling connection: ${error}`);
                }
                if (item.promise) {
                    if (item.promise.timer) {
                        this.adapter.clearTimeout(item.promise.timer);
                        item.promise.timer = undefined;
                    }
                    item.promise.resolve = undefined;
                    item.promise = undefined;
                }
            });
        });

        this.app.use(`${this.routerPrefix}v1/command/:command`, async (_req: Request, res: Response): Promise<void> => {
            const req = _req as RequestExt;
            if (this.adapter.config.noCommands) {
                res.status(404).json({ error: `Commands are disabled` });
                return;
            }

            let command = req.originalUrl.startsWith(`/${WEB_EXTENSION_PREFIX}`)
                ? req.originalUrl.split('/')[4]
                : req.originalUrl.split('/')[3];
            command = command.split('?')[0];

            const handler = this.commands.getCommandHandler(command);
            if (handler && command !== 'cmdExec' && command !== 'sendToHost') {
                const args = getParamNames(handler).map(item => (item[0] === '_' ? item.substring(1) : item));

                args.shift(); // remove socket
                // try to parse a query or body
                let params = parseQuery(req.originalUrl);
                if (req.body) {
                    Object.assign(params, req.body);
                }
                if (DEFAULT_VALUES[command]) {
                    params = Object.assign({}, DEFAULT_VALUES[command], params);
                }

                // check if all parameters are set
                const problem = args.find(
                    name =>
                        name !== 'callback' &&
                        name !== 'options' &&
                        name !== 'adapterName' &&
                        name !== 'update' &&
                        !Object.prototype.hasOwnProperty.call(params, name),
                );

                if (problem) {
                    res.status(422).json({
                        error: `Argument '${problem}' not found. Following arguments are expected: '${args.join("', '")}'`,
                    });
                    return;
                }

                // We must calculate _acl here, because socket-classes does not check it if a user is already defined
                let _acl: ioBroker.PermissionSet;

                if (req._user) {
                    if (req._user === 'system.user.admin') {
                        _acl = this.adminAcl!;
                    } else {
                        _acl = await this.adapter.calculatePermissionsAsync(
                            req._user,
                            COMMANDS_PERMISSIONS as CommandsPermissions,
                        );
                    }
                } else {
                    _acl = this.adminAcl!;
                }

                const _arguments: any[] = [
                    // this object simulates the socket
                    { _acl },
                ];

                let error = '';
                args.forEach(name => {
                    if (name !== 'callback') {
                        if (name === 'options' || name === 'params' || name === 'obj' || name === 'message') {
                            // try to convert
                            if (
                                typeof params[name] === 'string' &&
                                params[name].startsWith('{') &&
                                params[name].endsWith('}')
                            ) {
                                try {
                                    params[name] = JSON.parse(params[name]);
                                } catch (_error) {
                                    error = `Cannot parse ${name}: ${_error}`;
                                    return;
                                }
                            }
                        }

                        if (name === 'update' && params.update === undefined) {
                            params.update = false;
                        }

                        if (params[name] === 'true') {
                            params[name] = true;
                        } else if (params[name] === 'false') {
                            params[name] = false;
                        }
                        _arguments.push(params[name]);
                    }
                });

                // try to convert arguments for setState and setForeignState
                if (command === 'setState' || command === 'setForeignState') {
                    // read an object
                    try {
                        const stateObj: ioBroker.StateObject | null | undefined =
                            (await this.adapter.getForeignObjectAsync(_arguments[1], { user: req._user })) as
                                ioBroker.StateObject | null | undefined;
                        if (stateObj?.common?.type) {
                            if (
                                typeof _arguments[2] === 'string' &&
                                _arguments[2].trim().startsWith('{') &&
                                _arguments[2].trim().endsWith('}')
                            ) {
                                try {
                                    _arguments[2] = JSON.parse(_arguments[2]);
                                } catch {
                                    this.adapter.log.warn(`Cannot parse JSON: ${_arguments[2]}`);
                                }
                            }
                            if (typeof _arguments[2] !== 'object') {
                                if (stateObj.common.type === 'number') {
                                    _arguments[2] = parseFloat(_arguments[2]);
                                } else if (stateObj.common.type === 'boolean') {
                                    _arguments[2] =
                                        _arguments[2] === 'true' ||
                                        _arguments[2] === true ||
                                        _arguments[2] === 1 ||
                                        _arguments[2] === '1' ||
                                        _arguments[2] === 'on' ||
                                        _arguments[2] === 'ON';
                                } else if (stateObj.common.type === 'string') {
                                    _arguments[2] = _arguments[2].toString();
                                }
                                if (params.ack === 'true') {
                                    _arguments[2] = { val: _arguments[2], ack: true };
                                }
                            }
                        }
                    } catch (error) {
                        res.status(501).json({ error });
                        return;
                    }
                }

                if (!error) {
                    if (args[args.length - 1] === 'callback') {
                        _arguments.push((error: string | null, ...args: any[]): void => {
                            if (command === 'sendTo') {
                                res.json(error);
                            } else if (command === 'getHostByIp') {
                                res.json({ ip: error, result: args[0] });
                            } else if (command === 'authEnabled') {
                                res.json({ secure: error, user: args[0] });
                            } else if (args.length === 1) {
                                res.status(error ? 500 : 200).json({ error, result: args[0] });
                            } else {
                                // if file
                                if (
                                    (params.binary === null || params.binary === true || params.binary === 'true') &&
                                    Buffer.isBuffer(args[0])
                                ) {
                                    if (args[1] && typeof args[1] === 'string' && args[1].includes('/')) {
                                        res.set('Content-Type', args[1]);
                                    }
                                    res.send(args[0]);
                                } else if (
                                    (params.binary === null || params.binary === true || params.binary === 'true') &&
                                    Buffer.isBuffer(args[1])
                                ) {
                                    res.send(args[1]);
                                } else {
                                    res.status(error ? 500 : 200).json({ error, results: args });
                                }
                            }
                        });
                        // @ts-expect-error
                        // eslint-disable-next-line prefer-spread
                        handler.apply(null, _arguments);
                    } else {
                        // @ts-expect-error
                        // eslint-disable-next-line prefer-spread
                        handler.apply(null, _arguments);
                        // just execute. No callback
                        res.json({ result: 'OK' });
                    }
                } else {
                    res.status(422).json({ error });
                }
            } else {
                res.status(404).json({ error: `Command ${command} not found` });
            }
        });

        this.app.get(`${this.routerPrefix}log/:logFile`, (req, res) => {
            let parts: string[] = [];
            try {
                parts = decodeURIComponent(req.url).split('/');
            } catch {
                this.adapter.log.warn(`Cannot decode "${req.url}"`);
            }

            if (req.originalUrl.startsWith(`/${WEB_EXTENSION_PREFIX}`)) {
                parts.shift();
            }

            if (parts.length === 5) {
                parts.shift();
                parts.shift();
                const [host, transport] = parts;
                parts = parts.splice(2);
                const filename = parts.join('/');
                this.adapter.sendToHost(
                    `system.host.${host}`,
                    'getLogFile',
                    { filename, transport },
                    (result: any): void => {
                        if (!result || result.error) {
                            res.status(404).send(`File ${escapeHtml(filename)} not found`);
                        } else {
                            if (result.gz) {
                                if (result.size > 1024 * 1024) {
                                    res.header('Content-Type', 'application/gzip');
                                    res.send(result.data);
                                } else {
                                    try {
                                        this.unzipFile(filename, result.data, res);
                                    } catch (e) {
                                        res.header('Content-Type', 'application/gzip');
                                        res.send(result.data);
                                        this.adapter.log.error(`Cannot extract file ${filename}: ${e}`);
                                    }
                                }
                            } else if (result.data === undefined || result.data === null) {
                                res.status(404).send(`File ${escapeHtml(filename)} not found`);
                            } else if (result.size > 2 * 1024 * 1024) {
                                res.header('Content-Type', 'text/plain');
                                res.send(result.data);
                            } else {
                                res.header('Content-Type', 'text/html');
                                res.send(decorateLogFile(null, result.data));
                            }
                        }
                    },
                );
            } else {
                parts = parts.splice(2);
                const transport = parts.shift() || '';
                let filename = parts.join('/');
                const config = this.adapter.systemConfig;

                // detect file log
                if (config?.log?.transport) {
                    if (
                        Object.prototype.hasOwnProperty.call(config.log.transport, transport) &&
                        config.log.transport[transport].type === 'file'
                    ) {
                        let logFolder;
                        if (config.log.transport[transport].filename) {
                            parts = config.log.transport[transport].filename.replace(/\\/g, '/').split('/');
                            parts.pop();
                            logFolder = path.normalize(parts.join('/'));
                        } else {
                            logFolder = path.join(process.cwd(), 'log');
                        }

                        if (logFolder[0] !== '/' && logFolder[0] !== '\\' && !logFolder.match(/^[a-zA-Z]:/)) {
                            const _logFolder = path
                                .normalize(path.join(`${__dirname}/../../../`, logFolder).replace(/\\/g, '/'))
                                .replace(/\\/g, '/');
                            if (!fs.existsSync(_logFolder)) {
                                logFolder = path
                                    .normalize(path.join(`${__dirname}/../../`, logFolder).replace(/\\/g, '/'))
                                    .replace(/\\/g, '/');
                            } else {
                                logFolder = _logFolder;
                            }
                        }

                        filename = path
                            .normalize(path.join(logFolder, filename).replace(/\\/g, '/'))
                            .replace(/\\/g, '/');

                        if (filename.startsWith(logFolder) && fs.existsSync(filename)) {
                            const stat = fs.lstatSync(filename);
                            // if a file is archived
                            if (filename.toLowerCase().endsWith('.gz')) {
                                // try to not process to big files
                                if (stat.size > 1024 * 1024 /* || !fs.existsSync('/dev/null')*/) {
                                    res.header('Content-Type', 'application/gzip');
                                    res.sendFile(filename);
                                } else {
                                    try {
                                        this.unzipFile(filename, fs.readFileSync(filename), res);
                                    } catch (e) {
                                        res.header('Content-Type', 'application/gzip');
                                        res.sendFile(filename);
                                        this.adapter.log.error(`Cannot extract file ${filename}: ${e}`);
                                    }
                                }
                            } else if (stat.size > 2 * 1024 * 1024) {
                                res.header('Content-Type', 'text/plain');
                                res.sendFile(filename);
                            } else {
                                res.header('Content-Type', 'text/html');
                                res.send(decorateLogFile(filename));
                            }

                            return;
                        }
                    }
                }

                res.status(404).send(`File ${escapeHtml(filename)} not found`);
            }
        });

        // parse binary files (must match the writeFile route `/v1/file/{objectId}/{fileName}`)
        this.app.post(
            `${this.routerPrefix}v1/file/:objectId/:fileName`,
            multer().fields([{ name: 'file', maxCount: 1 }]),
            (_req, _res, next) => next(),
        );

        // read default history
        if (!this.config.dataSource) {
            void this.adapter.getForeignObjectAsync('system.config').then(obj => {
                if (obj?.common?.defaultHistory) {
                    this.config.dataSource = obj.common.defaultHistory;
                }
            });
        }

        // Minimal manual binding of swagger paths (replacement for swagger-node-runner-fork)
        try {
            const paths = swaggerDocument.paths || {};
            const controllerCache: Record<string, any> = {};
            const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
            Object.keys(paths).forEach(swaggerPath => {
                const pathItem: any = paths[swaggerPath];
                METHODS.forEach(method => {
                    const op = pathItem[method];
                    if (!op) {
                        return;
                    }
                    const controllerName = op['x-swagger-router-controller'] || pathItem['x-swagger-router-controller'];
                    const operationId = op.operationId;
                    if (!controllerName || !operationId) {
                        return;
                    }
                    if (!controllerCache[controllerName]) {
                        try {
                            // eslint-disable-next-line @typescript-eslint/no-require-imports
                            controllerCache[controllerName] = require(
                                path.join(__dirname, 'api', 'controllers', `${controllerName}.js`),
                            );
                        } catch (e) {
                            this.adapter.log.error(`Cannot load controller '${controllerName}': ${e}`);
                            return;
                        }
                    }
                    const handler = controllerCache[controllerName][operationId];
                    if (typeof handler !== 'function') {
                        this.adapter.log.warn(`Handler '${operationId}' missing in controller '${controllerName}'`);
                        return;
                    }
                    // collect path params (merge path & op parameters)
                    const params: { in: string; name: string }[] = [];
                    if (Array.isArray(pathItem.parameters)) {
                        pathItem.parameters.forEach(
                            (p: any) => p?.in === 'path' && params.push({ in: p.in, name: p.name }),
                        );
                    }
                    if (Array.isArray(op.parameters)) {
                        op.parameters.forEach((p: any) => {
                            if (p?.in === 'path' && !params.find(pp => pp.name === p.name)) {
                                params.push({ in: p.in, name: p.name });
                            }
                        });
                    }
                    const expressPath = swaggerPath.replace(/\{([^}]+)}/g, ':$1');
                    const fullPath =
                        `${this.routerPrefix}v1${expressPath.startsWith('/') ? '' : '/'}${expressPath}`.replace(
                            /\/+/g,
                            '/',
                        );
                    (this.app as any)[method](fullPath, (req: Request, res: Response) => {
                        this.adapter.log.silly?.(`Register route hit: [${method.toUpperCase()}] ${fullPath}`);
                        (req as RequestExt).swagger = { operation: { parameters: params } } as Swagger;
                        try {
                            handler(req, res);
                        } catch (e) {
                            this.adapter.log.error(`Error in handler ${operationId}: ${e}`);
                            res.status(500).json({ error: 'internal error' });
                        }
                    });
                    this.adapter.log.debug(
                        `Bound route ${method.toUpperCase()} ${fullPath} -> ${controllerName}.${operationId}`,
                    );
                });
            });
        } catch (e) {
            this.adapter.log.error(`Failed to bind swagger routes: ${e}`);
        }

        if (this.config.webInstance) {
            this.adapter.setForeignState(`${this.namespace}.info.extension`, true, true); // ignore await
        }

        readyCallback();
    }

    private unzipFile(fileName: string, data: Buffer, res: Response): void {
        // extract the file
        try {
            const text = gunzipSync(data).toString('utf8');
            if (text.length > 2 * 1024 * 1024) {
                res.header('Content-Type', 'text/plain');
                res.send(text);
            } else {
                res.header('Content-Type', 'text/html');
                res.send(decorateLogFile(fileName, text));
            }
        } catch (e) {
            res.header('Content-Type', 'application/gzip');
            res.send(data);
            this.adapter.log.error(`Cannot extract file ${fileName}: ${e}`);
        }
    }

    /**
     * Checks the login of a request and stores the user in it. Answers the request itself if the login is refused.
     *
     * @param req request
     * @param res response
     * @returns true if the request may go on
     */
    private async isAuthenticated(req: RequestExt, res: Response): Promise<boolean> {
        if (!this.config.auth) {
            req._user = this.defaultUser;
            return true;
        }
        try {
            const { user, error } = await this.checkLogin(req);
            if (user) {
                req._user = user;
                return true;
            }
            res.status(401).send({ error });
        } catch (e) {
            this.adapter.log.error(`Cannot check the login: ${e}`);
            res.status(500).send({ error: 'Cannot check the login' });
        }
        return false;
    }

    /**
     * Checks the access token or the user and the password of a request.
     *
     * The OAuth2 handler of `@iobroker/webserver` has the same rules, but as a web extension it is not in front of the
     * API, if the authentication of web is switched off. So the rules are applied here too.
     *
     * @param req request
     * @returns the user or the reason of the refusal
     */
    private async checkLogin(req: RequestExt): Promise<{ user?: `system.user.${string}`; error?: string }> {
        let { user, pass } = parseQuery(req.url);
        const authorization = req.headers.authorization;

        if (!user || !pass) {
            if (authorization?.startsWith('Basic ')) {
                const auth = Buffer.from(authorization.substring(6), 'base64').toString('utf8');
                const pos = auth.indexOf(':');
                if (pos !== -1) {
                    user = auth.substring(0, pos);
                    pass = auth.substring(pos + 1);
                }
            } else if (authorization?.startsWith('Bearer ')) {
                return this.checkAccessToken(authorization.split(' ')[1]);
            }
        }
        if (!user || !pass) {
            return { error: 'User is required' };
        }

        const id: `system.user.${string}` = user.startsWith('system.user.') ? user : `system.user.${user}`;
        const { success, realUser } = await new Promise<{ success: boolean; realUser: string }>((resolve, reject) => {
            this.adapter
                .checkPassword(id, pass, (success, realUser) => resolve({ success, realUser: realUser || id }))
                .catch(reject);
        });
        if (!success) {
            this.adapter.log.warn(`Invalid password or user name: ${id}`);
            return { error: `Invalid password or user name: ${id}` };
        }
        if (await this.secondFactor.isEnabled(realUser)) {
            this.adapter.log.warn(`"${id}" uses two-factor authentication and cannot log in with the password alone`);
            return { error: 'Two-factor authentication is enabled for this user: an access token is required' };
        }
        return { user: id };
    }

    /**
     * Checks an access token: the user must not be disabled or deleted and must not have got a new password since.
     *
     * @param accessToken token from the `Authorization` header
     * @returns the user or the reason of the refusal
     */
    private async checkAccessToken(accessToken: string): Promise<{ user?: `system.user.${string}`; error?: string }> {
        const session = await new Promise<Record<string, any> | null | undefined>((resolve, reject) => {
            Promise.resolve(this.adapter.getSession(`a:${accessToken}`, resolve)).catch(reject);
        });
        if (!session?.user || !(await this.userSession.isValid(session.user, session.passwordMark))) {
            this.adapter.log.warn('Invalid access token');
            return { error: 'Invalid access token' };
        }
        return { user: `system.user.${session.user}` };
    }

    /**
     * Holds the subscription of a state or an object for one more holder. The state is subscribed only for the
     * first holder (js-controller counts every subscription of a state for the adapters with autoSubscribe), an
     * object for every holder, so that js-controller checks the rights of the user every time.
     *
     * @param type state or object
     * @param id ID or pattern
     * @param options user and owner rights to check
     * @param options.user user whose rights js-controller checks
     * @param options.limitToOwnerRights only if the user owns the object
     */
    private async holdSubscription(
        type: 'state' | 'object',
        id: string,
        options?: { user: `system.user.${string}`; limitToOwnerRights?: boolean },
    ): Promise<void> {
        const key = `${type}:${id}`;
        const holders = this.subscriptionHolders.get(key) || 0;
        // Count first, so that a holder that lets go meanwhile does not unsubscribe it
        this.subscriptionHolders.set(key, holders + 1);
        try {
            if (type === 'object') {
                await this.adapter.subscribeForeignObjectsAsync(id, options);
            } else if (!holders) {
                await this.adapter.subscribeForeignStatesAsync(id, options);
            }
        } catch (error) {
            // Not subscribed for this holder
            const count = (this.subscriptionHolders.get(key) || 1) - 1;
            if (count) {
                this.subscriptionHolders.set(key, count);
            } else {
                this.subscriptionHolders.delete(key);
            }
            throw error;
        }
    }

    /**
     * Gives up the subscription of a state or an object for one holder and unsubscribes it when it was the last one
     *
     * @param type state or object
     * @param id ID or pattern
     * @param options user and owner rights
     * @param options.user user whose rights js-controller checks
     * @param options.limitToOwnerRights only if the user owns the object
     */
    private async releaseSubscription(
        type: 'state' | 'object',
        id: string,
        options?: { user: `system.user.${string}`; limitToOwnerRights?: boolean },
    ): Promise<void> {
        const key = `${type}:${id}`;
        const holders = this.subscriptionHolders.get(key);
        if (!holders) {
            return;
        }
        if (holders > 1) {
            this.subscriptionHolders.set(key, holders - 1);
            return;
        }
        this.subscriptionHolders.delete(key);
        if (type === 'object') {
            this.adapter.log.debug(`Unsubscribe from object "${id}"`);
            await this.adapter.unsubscribeForeignObjectsAsync(id, options);
        } else {
            this.adapter.log.debug(`Unsubscribe from state "${id}"`);
            await this.adapter.unsubscribeForeignStatesAsync(id, options);
        }
    }

    private async _validateUrlHook(item: { urlHook: string; errors?: number }): Promise<string | undefined> {
        try {
            await axios.post(
                item.urlHook,
                { test: true },
                {
                    timeout: this.config.hookTimeout as number,
                    validateStatus: status => status < 400,
                },
            );
        } catch (error) {
            if (error.response) {
                this.adapter.log.warn(
                    `Cannot report to hook "${item.urlHook}": ${error.response.data || error.response.status}`,
                );
            } else {
                this.adapter.log.warn(`Cannot report to hook "${item.urlHook}": ${JSON.stringify(error)}`);
            }
            item.errors = item.errors || 0;
            item.errors++;
            if (item.errors > 2) {
                this.adapter.log.warn(`3 errors by "${item.urlHook}": all subscriptions removed`);
                await this.unregisterSubscribe(item.urlHook, null, 'state');
                await this.unregisterSubscribe(item.urlHook, null, 'object');
            }

            return 'Cannot validate URL';
        }
    }

    private async reportChange(
        item: TaskStore,
        data:
            | { id: string; state: ioBroker.State | null | undefined }
            | { id: string; obj: ioBroker.Object | null | undefined }
            | { disconnect: boolean },
    ): Promise<void> {
        if (item.polling) {
            if (item.promise) {
                item.promise.resolve?.(JSON.stringify(data));
            } else {
                item.queue ||= [];
                const now = Date.now();
                item.queue.push({ data: JSON.stringify(data), ts: now });

                // delete too old entries
                for (let d = item.queue.length - 1; d >= 0; d--) {
                    if (now - item.queue[d].ts > 3000) {
                        this.adapter.log.debug(`[${item.urlHook}] Data update skipped, as no handler (${d + 1})`);
                        item.queue.splice(0, d + 1);
                        break;
                    }
                }
            }
        } else {
            try {
                await axios.post(item.urlHook, data, {
                    timeout: this.config.hookTimeout as number,
                    validateStatus: status => status < 400,
                });
            } catch (error) {
                if (error.response) {
                    this.adapter.log.warn(
                        `Cannot report to hook "${item.urlHook}": ${error.response.data || error.response.status}`,
                    );
                } else {
                    this.adapter.log.warn(`Cannot report to hook "${item.urlHook}": ${JSON.stringify(error)}`);
                }
                item.errors ||= 0;
                item.errors++;
                if (item.errors > 2) {
                    this.adapter.log.warn(`3 errors by "${item.urlHook}": all subscriptions removed`);
                    await this.unregisterSubscribe(item.urlHook, null, 'state');
                    await this.unregisterSubscribe(item.urlHook, null, 'object');
                }
            }
        }
    }

    private async _checkHooks(): Promise<void> {
        const hooks = Object.keys(this.subscribes);
        for (let i = 0; i < hooks.length; i++) {
            if (!this.subscribes[hooks[i]].polling) {
                await this._validateUrlHook(this.subscribes[hooks[i]]);
            }
        }
    }

    private _executeGC = async (): Promise<void> => {
        const hashes = Object.keys(this.subscribes).filter(urlHash => this.subscribes[urlHash].polling);

        if (!hashes.length) {
            if (this.gcInterval) {
                this.adapter.clearInterval(this.gcInterval);
                this.gcInterval = null;
            }
        } else {
            const now = Date.now();
            for (const urlHash of hashes) {
                if (!this.subscribes[urlHash]) {
                    continue;
                }
                // kill all subscriptions after 2 minutes
                if (now - this.subscribes[urlHash].ts > (this.subscribes[urlHash].timeout || 30000) * 1.5) {
                    if (this.subscribes[urlHash].promise) {
                        // this should never happen
                        this.subscribes[urlHash].promise.resolve!();
                    }
                    // unsubscribe
                    const store = this.subscribes[urlHash];
                    delete this.subscribes[urlHash];
                    for (const item of store.state || []) {
                        this.adapter.log.debug(`[${store.urlHook}] unsubscribe from state: ${item.id}`);
                        await this.releaseSubscription('state', item.id);
                    }
                    for (const item of store.object || []) {
                        this.adapter.log.debug(`[${store.urlHook}] unsubscribe from object: ${item.id}`);
                        await this.releaseSubscription('object', item.id);
                    }

                    this.adapter.log.debug(`[${store.urlHook}] Destroy connection due inactivity`);
                }
            }
        }
    };

    private startGC(): void {
        this.gcInterval ||= this.adapter.setInterval(() => this._executeGC(), 30000) ?? null;
    }

    registerSubscribe = async (
        urlHook: string,
        id: string,
        type: 'state' | 'object',
        user: `system.user.${string}`,
        options:
            | {
                  delta?: number | string;
                  method: SubscribeMethod;
                  onchange?: boolean | string;
              }
            | SubscribeMethod,
    ): Promise<string | void> => {
        if (typeof options === 'string') {
            options = { method: options };
        }
        if (options.delta) {
            options.delta = parseFloat(options.delta as string);
        } else {
            delete options.delta;
        }
        if (options.onchange) {
            options.onchange = options.onchange === true || options.onchange === 'true';
        } else {
            delete options.onchange;
        }

        const urlHash = crypto.createHash('md5').update(urlHook).digest('hex');
        if (!this.subscribes[urlHash]) {
            if (options.method !== 'polling') {
                const error = await this._validateUrlHook({ urlHook });
                if (error) {
                    return `No valid answer from URL hook: ${error}`;
                }
            } else if (options.method === 'polling') {
                this.adapter.log.debug(`[${urlHook}] Subscribe on connection`);
                this.startGC();
            }

            this.subscribes[urlHash] = {
                state: [],
                object: [],
                timeout: 30000,
                urlHook,
                polling: options.method === 'polling',
                ts: Date.now(),
            };
        }

        if (
            !this.subscribes[urlHash][type].find(
                item => item.id === id, // && (!item.method || item.method === options.method),
            )
        ) {
            const item: Task = { id, delta: options.delta, onchange: options.onchange };
            const store = this.subscribes[urlHash];
            store[type].push(item);
            if (item.id.includes('*')) {
                item.regEx = new RegExp(pattern2RegEx(item.id));
            }

            this.adapter.log.debug(`[${urlHook}] Subscribe on ${type} "${id}"`);
            try {
                await this.holdSubscription(type, id, {
                    user,
                    limitToOwnerRights: this.adapter.config.onlyAllowWhenUserIsOwner,
                });
            } catch (error) {
                // Not subscribed: forget the task again
                const pos = store[type].indexOf(item);
                if (pos !== -1) {
                    store[type].splice(pos, 1);
                }
                if (this.subscribes[urlHash] === store && !store.state.length && !store.object.length) {
                    delete this.subscribes[urlHash];
                }
                throw error;
            }

            if (type === 'state') {
                if (!item.regEx && (options.onchange || options.delta)) {
                    const stateValue = await this.adapter.getForeignStateAsync(id, getUserOptions(this.adapter, user));
                    if (stateValue) {
                        item.val = stateValue.val;
                    } else {
                        item.val = null;
                    }
                }
            }
        }

        if (this.config.checkInterval) {
            if (!this.checkInterval) {
                this.adapter.log.debug(`start checker`);
                this.checkInterval =
                    this.adapter.setInterval(() => this._checkHooks(), this.config.checkInterval as number) ?? null;
            }
        } else {
            this.adapter.log.warn('No check interval set! The connections are valid forever.');
        }
    };

    getSubscribes = (urlHook: string, _id: string, type: 'state' | 'object'): string[] | null => {
        const urlHash = crypto.createHash('md5').update(urlHook).digest('hex');
        if (this.subscribes[urlHash]) {
            return this.subscribes[urlHash][type].map(item => item.id);
        }
        return null;
    };

    unregisterSubscribe = async (
        urlHook: string,
        id: null | string,
        type: 'state' | 'object',
        user?: `system.user.${string}`,
    ): Promise<void> => {
        const urlHash = crypto.createHash('md5').update(urlHook).digest('hex');
        const store = this.subscribes[urlHash];
        if (store) {
            // Take the tasks out first, so that a subscription of this hook that comes in meanwhile is kept
            const removed = id ? store[type].filter(item => item.id === id) : store[type];
            store[type] = id ? store[type].filter(item => item.id !== id) : [];

            for (const item of removed) {
                // Other hooks and requests may still hold the same ID: it is unsubscribed only for the last one
                await this.releaseSubscription(type, item.id, {
                    user: user || 'system.user.admin',
                    limitToOwnerRights: this.adapter.config.onlyAllowWhenUserIsOwner,
                }); // allow unsubscribing always
            }

            if (this.subscribes[urlHash] === store && !store.state.length && !store.object.length) {
                delete this.subscribes[urlHash];

                if (!Object.keys(this.subscribes).length) {
                    this.adapter.log.debug(`Stop checker`);
                    if (this.checkInterval) {
                        this.adapter.clearInterval(this.checkInterval);
                        this.checkInterval = null;
                    }
                }
            }
        }
    };

    public stateChange = async (id: string, state: ioBroker.State | null | undefined): Promise<void> => {
        if (state?.ack) {
            // Answer every request that waits for the acknowledgement of this state
            for (const task of this._waitFor.filter(task => task.id === id)) {
                if (this.endWait(task)) {
                    setImmediate(() => {
                        if (!task.res.headersSent) {
                            task.res.json({ ...state, id });
                        }
                    });
                }
            }
        }

        for (const urlHash of Object.keys(this.subscribes)) {
            if (!this.subscribes[urlHash]) {
                continue;
            }
            for (const item of this.subscribes[urlHash].state) {
                // check if id
                if ((!item.regEx && item.id === id) || item.regEx?.test(id)) {
                    if (
                        state &&
                        state.val !== null &&
                        item.delta &&
                        item.val !== null &&
                        Math.abs((item.val as number) - (state.val as number)) < item.delta
                    ) {
                        // ignore
                        this.adapter.log.debug(
                            `State change for "${id}" ignored as delta (${item.val} - ${state.val}) is less than ${item.delta}`,
                        );
                        continue;
                    }
                    if (state && item.onchange && !item.delta && item.val === state.val) {
                        // ignore
                        this.adapter.log.debug(`State change for "${id}" ignored as does not changed (${state.val})`);
                        continue;
                    }
                    if (state && state.val !== null && (item.delta || item.onchange)) {
                        // remember last value
                        item.val = state.val;
                    }

                    await this.reportChange(this.subscribes[urlHash], { id, state });
                }
            }
        }
    };

    public objectChange = async (id: string, obj: ioBroker.Object | null | undefined): Promise<void> => {
        for (const urlHash of Object.keys(this.subscribes)) {
            if (!this.subscribes[urlHash]) {
                continue;
            }
            for (const item of this.subscribes[urlHash].object) {
                // check if id
                if ((!item.regEx && item.id === id) || item.regEx?.test(id)) {
                    await this.reportChange(this.subscribes[urlHash], { id, obj });
                }
            }
        }
    };

    /**
     * Ends the wait of a request for the acknowledgement of its state: stops its timer and gives up its subscription
     *
     * @param task the waiting request
     * @param release give up the subscription of the state for this request
     * @returns false if the wait was already over
     */
    private endWait(task: WaitingRequest, release = true): boolean {
        const pos = this._waitFor.indexOf(task);
        if (pos === -1) {
            return false;
        }
        this._waitFor.splice(pos, 1);
        if (task.timer) {
            this.adapter.clearTimeout(task.timer);
            task.timer = undefined;
        }
        if (release) {
            this.releaseSubscription('state', task.id).catch(error =>
                this.adapter.log.warn(`Cannot unsubscribe from state "${task.id}": ${error}`),
            );
        }
        return true;
    }

    /**
     * Waits for the acknowledgement (ack=true) of a state, that the request writes after this call, and answers it
     * with the acknowledged state, or with 501 when the time is up
     *
     * @param task the request
     * @returns a function that ends the wait without an answer, e.g. when the write failed
     */
    addTimeout = async (task: WaitingRequest): Promise<() => void> => {
        this._waitFor.push(task);
        try {
            await this.holdSubscription('state', task.id);
        } catch (error) {
            const pos = this._waitFor.indexOf(task);
            if (pos !== -1) {
                this._waitFor.splice(pos, 1);
            }
            throw error;
        }

        // Not when unload() ended the wait meanwhile
        if (this._waitFor.includes(task)) {
            task.timer = this.adapter.setTimeout(() => {
                task.timer = undefined;
                if (this.endWait(task) && !task.res.headersSent) {
                    task.res.status(501).json({ error: 'timeout', id: task.id, val: task.val });
                }
            }, task.timeout);
        }

        return (): void => {
            this.endWait(task);
        };
    };

    async unload(): Promise<void> {
        // No state changes come any more: answer the requests that still wait for an acknowledgement
        for (const task of [...this._waitFor]) {
            if (this.endWait(task, false) && !task.res.headersSent) {
                task.res.status(503).json({ error: 'REST-API was stopped', id: task.id, val: task.val });
            }
        }

        if (this.config.webInstance) {
            await this.adapter.setForeignStateAsync(`${this.namespace}.info.extension`, false, true);
        }

        if (this.checkInterval) {
            this.adapter.clearInterval(this.checkInterval);
            this.checkInterval = null;
        }
        if (this.gcInterval) {
            this.adapter.clearInterval(this.gcInterval);
            this.gcInterval = null;
        }

        // send to all hooks, disconnect event (all at once: web gives unload() 5 seconds)
        const stores = Object.values(this.subscribes);
        this.subscribes = {};
        await Promise.all(stores.map(store => this.reportChange(store, { disconnect: true })));

        // Give up all subscriptions, also with a web that does not do it for its extensions
        const keys = [...this.subscriptionHolders.keys()];
        this.subscriptionHolders.clear();
        for (const key of keys) {
            const id = key.substring(key.indexOf(':') + 1);
            try {
                if (key.startsWith('object:')) {
                    await this.adapter.unsubscribeForeignObjectsAsync(id);
                } else {
                    await this.adapter.unsubscribeForeignStatesAsync(id);
                }
            } catch (error) {
                this.adapter.log.warn(`Cannot unsubscribe from "${id}": ${error}`);
            }
        }
    }

    // deliver to web the link to Web interface
    welcomePage(): {
        link: string;
        name: string;
        img: string;
        color: string;
        order: number;
        pro: boolean;
    } {
        return {
            link: WEB_EXTENSION_PREFIX,
            name: 'REST-API',
            img: 'adapter/rest-api/rest-api.png',
            color: '#157c00',
            order: 10,
            pro: false,
        };
    }

    // Say to web instance to wait till this instance is initialized
    waitForReady(cb: (() => void) | null): void {
        void this.readyPromise.then(() => cb?.());
    }
}
