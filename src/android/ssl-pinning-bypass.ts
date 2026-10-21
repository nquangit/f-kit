import type { AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import {
  Java,
  installJavaMethodHook,
  withJava,
  type JavaMethodHookHandle
} from "./java.js";

// Adapted into lifecycle-managed modules from Maurizio Siddu's
// "Android ssl certificate pinning bypass script for various methods".

export interface AndroidSslPinningBypassConfig {
  enabled?: boolean;
  delayMs?: number;
  trustAllSslContext?: boolean;
  libraryHooks?: boolean;
  webViewHooks?: boolean;
  dynamicFallback?: boolean;
}

type JavaObject = Record<string, unknown>;
type HookResult = "void" | "true" | "first-argument" | "empty-list";

interface HookSpec {
  className: string;
  methodName: string;
  overload?: string[];
  result: HookResult;
}

interface JavaTypeDescriptor {
  className?: string;
  type?: string;
}

interface JavaOverload {
  argumentTypes?: JavaTypeDescriptor[];
  returnType?: JavaTypeDescriptor;
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaDispatcher {
  overload(...types: string[]): JavaOverload;
  overloads?: JavaOverload[];
}

let trustManagerSequence = 0;

const libraryHookSpecs: HookSpec[] = [
  { className: "okhttp3.CertificatePinner", methodName: "check", overload: ["java.lang.String", "java.util.List"], result: "void" },
  { className: "okhttp3.CertificatePinner", methodName: "check", overload: ["java.lang.String", "java.security.cert.Certificate"], result: "void" },
  { className: "okhttp3.CertificatePinner", methodName: "check", overload: ["java.lang.String", "[Ljava.security.cert.Certificate;"], result: "void" },
  { className: "okhttp3.CertificatePinner", methodName: "check$okhttp", overload: ["java.lang.String", "kotlin.jvm.functions.Function0"], result: "void" },
  { className: "com.datatheorem.android.trustkit.pinning.OkHostnameVerifier", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSession"], result: "true" },
  { className: "com.datatheorem.android.trustkit.pinning.OkHostnameVerifier", methodName: "verify", overload: ["java.lang.String", "java.security.cert.X509Certificate"], result: "true" },
  { className: "com.datatheorem.android.trustkit.pinning.PinningTrustManager", methodName: "checkServerTrusted", overload: ["[Ljava.security.cert.X509Certificate;", "java.lang.String"], result: "void" },
  { className: "com.android.org.conscrypt.TrustManagerImpl", methodName: "checkTrustedRecursive", result: "empty-list" },
  { className: "com.android.org.conscrypt.TrustManagerImpl", methodName: "verifyChain", result: "first-argument" },
  { className: "com.google.android.gms.org.conscrypt.TrustManagerImpl", methodName: "checkTrustedRecursive", result: "empty-list" },
  { className: "com.google.android.gms.org.conscrypt.TrustManagerImpl", methodName: "verifyChain", result: "first-argument" },
  { className: "appcelerator.https.PinningTrustManager", methodName: "checkServerTrusted", result: "void" },
  { className: "io.fabric.sdk.android.services.network.PinningTrustManager", methodName: "checkServerTrusted", result: "void" },
  { className: "com.android.org.conscrypt.OpenSSLSocketImpl", methodName: "verifyCertificateChain", result: "void" },
  { className: "com.android.org.conscrypt.OpenSSLEngineSocketImpl", methodName: "verifyCertificateChain", result: "void" },
  { className: "org.apache.harmony.xnet.provider.jsse.OpenSSLSocketImpl", methodName: "verifyCertificateChain", result: "void" },
  { className: "nl.xservices.plugins.sslCertificateChecker", methodName: "execute", overload: ["java.lang.String", "org.json.JSONArray", "org.apache.cordova.CallbackContext"], result: "true" },
  { className: "com.worklight.wlclient.api.WLClient", methodName: "pinTrustedCertificatePublicKey", overload: ["java.lang.String"], result: "void" },
  { className: "com.worklight.wlclient.api.WLClient", methodName: "pinTrustedCertificatePublicKey", overload: ["[Ljava.lang.String;"], result: "void" },
  { className: "com.worklight.wlclient.certificatepinning.HostNameVerifierWithCertificatePinning", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSocket"], result: "void" },
  { className: "com.worklight.wlclient.certificatepinning.HostNameVerifierWithCertificatePinning", methodName: "verify", overload: ["java.lang.String", "java.security.cert.X509Certificate"], result: "void" },
  { className: "com.worklight.wlclient.certificatepinning.HostNameVerifierWithCertificatePinning", methodName: "verify", overload: ["java.lang.String", "[Ljava.lang.String;", "[Ljava.lang.String;"], result: "void" },
  { className: "com.worklight.wlclient.certificatepinning.HostNameVerifierWithCertificatePinning", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSession"], result: "true" },
  { className: "com.android.org.conscrypt.CertPinManager", methodName: "checkChainPinning", overload: ["java.lang.String", "java.util.List"], result: "void" },
  { className: "com.android.org.conscrypt.CertPinManager", methodName: "isChainValid", overload: ["java.lang.String", "java.util.List"], result: "true" },
  { className: "com.commonsware.cwac.netsecurity.conscrypt.CertPinManager", methodName: "isChainValid", overload: ["java.lang.String", "java.util.List"], result: "true" },
  { className: "com.worklight.androidgap.plugin.WLCertificatePinningPlugin", methodName: "execute", overload: ["java.lang.String", "org.json.JSONArray", "org.apache.cordova.CallbackContext"], result: "true" },
  { className: "io.netty.handler.ssl.util.FingerprintTrustManagerFactory", methodName: "checkTrusted", result: "void" },
  { className: "org.jboss.netty.handler.ssl.util.FingerprintTrustManagerFactory", methodName: "checkTrusted", result: "void" },
  { className: "com.squareup.okhttp.CertificatePinner", methodName: "check", overload: ["java.lang.String", "java.security.cert.Certificate"], result: "void" },
  { className: "com.squareup.okhttp.CertificatePinner", methodName: "check", overload: ["java.lang.String", "java.util.List"], result: "void" },
  { className: "com.squareup.okhttp.internal.tls.OkHostnameVerifier", methodName: "verify", overload: ["java.lang.String", "java.security.cert.X509Certificate"], result: "true" },
  { className: "com.squareup.okhttp.internal.tls.OkHostnameVerifier", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSession"], result: "true" },
  { className: "ch.boye.httpclientandroidlib.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "java.security.cert.X509Certificate"], result: "void" },
  { className: "ch.boye.httpclientandroidlib.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSocket"], result: "void" },
  { className: "ch.boye.httpclientandroidlib.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSession"], result: "true" },
  { className: "ch.boye.httpclientandroidlib.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "[Ljava.lang.String;", "[Ljava.lang.String;", "boolean"], result: "void" },
  { className: "org.apache.http.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "java.security.cert.X509Certificate"], result: "void" },
  { className: "org.apache.http.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSocket"], result: "void" },
  { className: "org.apache.http.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "javax.net.ssl.SSLSession"], result: "true" },
  { className: "org.apache.http.conn.ssl.AbstractVerifier", methodName: "verify", overload: ["java.lang.String", "[Ljava.lang.String;", "[Ljava.lang.String;", "boolean"], result: "void" },
  { className: "diefferson.http_certificate_pinning.HttpCertificatePinning", methodName: "checkConnexion", overload: ["java.lang.String", "java.util.List", "java.util.Map", "int", "java.lang.String"], result: "true" },
  { className: "com.macif.plugin.sslpinningplugin.SslPinningPlugin", methodName: "checkConnexion", overload: ["java.lang.String", "java.util.List", "java.util.Map", "int", "java.lang.String"], result: "true" }
];

export function createAndroidSslPinningBypassModule(
  config: AndroidSslPinningBypassConfig = {}
): AgentModule {
  return {
    name: "android-ssl-pinning-bypass",
    enabled: config.enabled ?? true,
    setup(context) {
      const delayMs = Math.max(0, config.delayMs ?? 0);
      const hooks: JavaMethodHookHandle[] = [];
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timer = null;
        if (stopped) {
          return;
        }

        withJava(() => {
          if (stopped) {
            return;
          }

          if (config.trustAllSslContext ?? true) {
            installTrustAllSslContext(hooks, context.logger);
          }
          if (config.libraryHooks ?? true) {
            for (const spec of libraryHookSpecs) {
              installSpec(spec, hooks, context.logger);
            }
            installCronetHooks(hooks, context.logger);
          }
          if (config.webViewHooks ?? true) {
            installWebViewHooks(hooks, context.logger);
          }
          if (config.dynamicFallback ?? false) {
            installDynamicFallback(hooks, context.logger);
          }

          context.setState("androidSslPinningBypass", {
            enabled: true,
            installedHooks: hooks.length,
            dynamicFallback: config.dynamicFallback ?? false
          });
          context.logger.info("Android SSL pinning bypass ready", {
            installedHooks: hooks.length
          });
        }, { logger: context.logger });
      }, delayMs);

      return () => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        withJava(() => {
          detachHooks(hooks, context.logger);
          context.setState("androidSslPinningBypass", {
            enabled: true,
            installedHooks: 0,
            dynamicFallback: config.dynamicFallback ?? false
          });
        }, { logger: context.logger, now: true });
      };
    }
  };
}

function installTrustAllSslContext(hooks: JavaMethodHookHandle[], logger: Logger): void {
  try {
    const X509TrustManager = Java.use("javax.net.ssl.X509TrustManager");
    const SSLContext = useClass("javax.net.ssl.SSLContext");
    const className = `org.cinna.frida.TrustAllManager${trustManagerSequence++}`;
    const TrustManager = Java.registerClass({
      name: className,
      implements: [X509TrustManager],
      methods: {
        checkClientTrusted() {},
        checkServerTrusted() {},
        getAcceptedIssuers() {
          return [];
        }
      }
    }) as unknown as JavaObject;
    const trustManagers = Java.array("javax.net.ssl.TrustManager", [invoke(TrustManager, "$new")]);
    const dispatcher = SSLContext.init as JavaDispatcher;
    const overload = dispatcher.overload(
      "[Ljavax.net.ssl.KeyManager;",
      "[Ljavax.net.ssl.TrustManager;",
      "java.security.SecureRandom"
    );
    pushHook(hooks, installJavaMethodHook({
      className: "javax.net.ssl.SSLContext",
      methodName: "init",
      overload: [
        "[Ljavax.net.ssl.KeyManager;",
        "[Ljavax.net.ssl.TrustManager;",
        "java.security.SecureRandom"
      ],
      logger,
      implementation(this: unknown, keyManagers: unknown, _trustManagers: unknown, secureRandom: unknown) {
        logger.info("bypassing SSLContext.init trust managers");
        return overload.call(this, keyManagers, trustManagers, secureRandom);
      }
    }));
  } catch (error) {
    logger.warn("trust-all SSLContext hook unavailable", serializeError(error));
  }
}

function installSpec(spec: HookSpec, hooks: JavaMethodHookHandle[], logger: Logger): void {
  const overloads = resolveOverloads(spec.className, spec.methodName, spec.overload, logger);
  for (const overload of overloads) {
    pushHook(hooks, installJavaMethodHook({
      className: spec.className,
      methodName: spec.methodName,
      overload,
      logger,
      implementation(...args: unknown[]) {
        logger.info("bypassing Java certificate pinning check", {
          target: `${spec.className}.${spec.methodName}`
        });
        return resolveHookResult(spec.result, args);
      }
    }));
  }
}

function installWebViewHooks(hooks: JavaMethodHookHandle[], logger: Logger): void {
  const targets = ["android.webkit.WebViewClient", "org.apache.cordova.CordovaWebViewClient"];
  for (const className of targets) {
    const overload = [
      "android.webkit.WebView",
      "android.webkit.SslErrorHandler",
      "android.net.http.SslError"
    ];
    if (resolveOverloads(className, "onReceivedSslError", overload, logger).length === 0) {
      continue;
    }
    pushHook(hooks, installJavaMethodHook({
      className,
      methodName: "onReceivedSslError",
      overload,
      logger,
      implementation(_view: unknown, handler: unknown) {
        logger.info("proceeding past WebView SSL error", { className });
        invoke(asJavaObject(handler), "proceed");
      }
    }));
  }
}

function installCronetHooks(hooks: JavaMethodHookHandle[], logger: Logger): void {
  const className = "org.chromium.net.impl.CronetEngineBuilderImpl";
  installPassThroughWithArgs(className, "enablePublicKeyPinningBypassForLocalTrustAnchors", ["boolean"], [true], hooks, logger);
  installPassThroughWithArgs(
    className,
    "addPublicKeyPins",
    ["java.lang.String", "java.util.Set", "boolean", "java.util.Date"],
    "return-this",
    hooks,
    logger
  );
}

function installPassThroughWithArgs(
  className: string,
  methodName: string,
  signature: string[],
  replacement: unknown[] | "return-this",
  hooks: JavaMethodHookHandle[],
  logger: Logger
): void {
  const resolved = resolveOverloads(className, methodName, signature, logger);
  if (resolved.length === 0) {
    return;
  }
  const target = getDispatcher(className, methodName).overload(...signature);
  pushHook(hooks, installJavaMethodHook({
    className,
    methodName,
    overload: signature,
    logger,
    implementation(this: unknown, ...args: unknown[]) {
      logger.info("adjusting Cronet public-key pinning", { methodName });
      if (replacement === "return-this") {
        return this;
      }
      return target.call(this, ...replacement);
    }
  }));
}

function installDynamicFallback(hooks: JavaMethodHookHandle[], logger: Logger): void {
  const signature = ["java.lang.String"];
  if (resolveOverloads("javax.net.ssl.SSLPeerUnverifiedException", "$init", signature, logger).length === 0) {
    return;
  }
  const constructor = getDispatcher("javax.net.ssl.SSLPeerUnverifiedException", "$init").overload(...signature);
  const installedTargets = new Set<string>();
  pushHook(hooks, installJavaMethodHook({
    className: "javax.net.ssl.SSLPeerUnverifiedException",
    methodName: "$init",
    overload: signature,
    logger,
    implementation(this: unknown, reason: unknown) {
      try {
        const Thread = useClass("java.lang.Thread");
        const currentThread = asJavaObject(invoke(Thread, "currentThread"));
        const stack = invoke(currentThread, "getStackTrace") as ArrayLike<JavaObject>;
        let exceptionFrame = -1;
        for (let index = 0; index < stack.length; index += 1) {
          const frame = stack[index];
          if (
            frame !== undefined
            && String(invoke(frame, "getClassName")) === "javax.net.ssl.SSLPeerUnverifiedException"
          ) {
            exceptionFrame = index;
            break;
          }
        }
        const caller = stack[exceptionFrame + 1];
        if (exceptionFrame >= 0 && caller !== undefined) {
          const className = String(invoke(caller, "getClassName"));
          const methodName = String(invoke(caller, "getMethodName"));
          if (!className.endsWith(".ActiveSession") && methodName !== "<init>") {
            installDynamicTarget(className, methodName, installedTargets, hooks, logger);
          }
        }
      } catch (error) {
        logger.debug("dynamic SSL fallback could not identify the throwing method", {
          reason: String(reason),
          error: serializeError(error)
        });
      }
      return constructor.call(this, reason);
    }
  }));
}

function installDynamicTarget(
  className: string,
  methodName: string,
  installedTargets: Set<string>,
  hooks: JavaMethodHookHandle[],
  logger: Logger
): void {
  const dispatcher = getDispatcher(className, methodName);
  for (const overload of dispatcher.overloads ?? []) {
    const signature = (overload.argumentTypes ?? []).map(type => type.className ?? type.type ?? "");
    if (signature.some(type => type.length === 0)) {
      continue;
    }
    const key = `${className}.${methodName}(${signature.join(",")})`;
    if (installedTargets.has(key)) {
      continue;
    }
    const returnType = overload.returnType?.className ?? overload.returnType?.type ?? "void";
    const hook = installJavaMethodHook({
      className,
      methodName,
      overload: signature,
      logger,
      implementation() {
        logger.warn("dynamically bypassing SSL exception source", { target: key, returnType });
        return defaultReturnValue(returnType);
      }
    });
    if (hook !== null) {
      hooks.push(hook);
      installedTargets.add(key);
      logger.warn("dynamic SSL fallback installed a heuristic hook", { target: key, returnType });
    }
  }
}

function defaultReturnValue(typeName: string): unknown {
  if (typeName === "void") {
    return undefined;
  }
  if (typeName === "boolean") {
    return true;
  }
  if (["byte", "short", "int", "long", "float", "double", "char"].includes(typeName)) {
    return 0;
  }
  return null;
}

function resolveOverloads(
  className: string,
  methodName: string,
  requested: string[] | undefined,
  logger: Logger
): string[][] {
  try {
    const dispatcher = getDispatcher(className, methodName);
    if (requested !== undefined) {
      dispatcher.overload(...requested);
      return [requested];
    }
    return (dispatcher.overloads ?? []).map(overload =>
      (overload.argumentTypes ?? []).map(type => type.className ?? type.type ?? "")
    ).filter(signature => signature.every(type => type.length > 0));
  } catch (error) {
    logger.debug("optional SSL pinning target unavailable", {
      target: `${className}.${methodName}`,
      error: serializeError(error)
    });
    return [];
  }
}

function resolveHookResult(result: HookResult, args: unknown[]): unknown {
  if (result === "true") {
    return true;
  }
  if (result === "first-argument") {
    return args[0];
  }
  if (result === "empty-list") {
    return invoke(useClass("java.util.ArrayList"), "$new");
  }
  return undefined;
}

function getDispatcher(className: string, methodName: string): JavaDispatcher {
  const dispatcher = useClass(className)[methodName];
  if (typeof dispatcher !== "function" && (typeof dispatcher !== "object" || dispatcher === null)) {
    throw new Error(`Java method unavailable: ${className}.${methodName}`);
  }
  return dispatcher as JavaDispatcher;
}

function detachHooks(hooks: JavaMethodHookHandle[], logger: Logger): void {
  while (hooks.length > 0) {
    try {
      hooks.pop()?.detach();
    } catch (error) {
      logger.error("failed to restore SSL pinning hook", serializeError(error));
    }
  }
}

function pushHook(hooks: JavaMethodHookHandle[], hook: JavaMethodHookHandle | null): void {
  if (hook !== null) {
    hooks.push(hook);
  }
}

function useClass(className: string): JavaObject {
  return Java.use(className) as unknown as JavaObject;
}

function asJavaObject(value: unknown): JavaObject {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) {
    throw new Error("expected a Java object");
  }
  return value as JavaObject;
}

function invoke(target: JavaObject, methodName: string, ...args: unknown[]): unknown {
  const method = target[methodName];
  if (typeof method !== "function") {
    throw new Error(`Java method unavailable: ${methodName}`);
  }
  return method.apply(target, args);
}
