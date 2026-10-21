import type { AgentModule } from "../core/agent.js";
import type { Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";
import {
  Java,
  installJavaMethodHook,
  withJava,
  type JavaMethodHookHandle
} from "./java.js";

export interface AndroidCertRepinningConfig {
  enabled?: boolean;
  certificatePath: string;
  delayMs?: number;
  certificateAlias?: string;
}

type JavaObject = Record<string, unknown>;

interface JavaOverload {
  call(thisArg: unknown, ...args: unknown[]): unknown;
}

interface JavaDispatcher {
  overload(...types: string[]): JavaOverload;
}

export function createAndroidCertRepinningModule(
  config: AndroidCertRepinningConfig
): AgentModule {
  return {
    name: "android-cert-repinning",
    enabled: config.enabled ?? true,
    setup(context) {
      const certificatePath = config.certificatePath.trim();
      const certificateAlias = config.certificateAlias ?? "ca";
      const delayMs = Math.max(0, config.delayMs ?? 0);
      let stopped = false;
      let hook: JavaMethodHookHandle | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;

      if (certificatePath.length === 0) {
        throw new Error("android cert re-pinning requires a non-empty certificatePath");
      }

      context.setState("androidCertRepinning", {
        enabled: true,
        certificatePath,
        installed: false
      });

      timer = setTimeout(() => {
        timer = null;
        if (stopped) {
          return;
        }

        withJava(() => {
          if (stopped) {
            return;
          }

          try {
            hook = installCertRepinningHook({
              certificatePath,
              certificateAlias,
              logger: context.logger
            });
            context.setState("androidCertRepinning", {
              enabled: true,
              certificatePath,
              installed: hook !== null
            });
          } catch (error) {
            context.logger.error("failed to install Android certificate re-pinning", {
              certificatePath,
              error: serializeError(error)
            });
          }
        }, { logger: context.logger });
      }, delayMs);

      return () => {
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }

        if (hook === null) {
          return;
        }

        withJava(() => {
          hook?.detach();
          hook = null;
          context.setState("androidCertRepinning", {
            enabled: true,
            certificatePath,
            installed: false
          });
        }, { logger: context.logger, now: true });
      };
    }
  };
}

interface InstallOptions {
  certificatePath: string;
  certificateAlias: string;
  logger: Logger;
}

function installCertRepinningHook(options: InstallOptions): JavaMethodHookHandle | null {
  const CertificateFactory = useClass("java.security.cert.CertificateFactory");
  const FileInputStream = useClass("java.io.FileInputStream");
  const BufferedInputStream = useClass("java.io.BufferedInputStream");
  const X509Certificate = Java.use("java.security.cert.X509Certificate");
  const KeyStore = useClass("java.security.KeyStore");
  const TrustManagerFactory = useClass("javax.net.ssl.TrustManagerFactory");
  const SSLContext = useClass("javax.net.ssl.SSLContext");

  options.logger.info("loading custom CA certificate", {
    certificatePath: options.certificatePath
  });

  const certificateFactory = asJavaObject(invoke(CertificateFactory, "getInstance", "X.509"));
  const fileInputStream = invoke(FileInputStream, "$new", options.certificatePath);
  const bufferedInputStream = asJavaObject(invoke(
    BufferedInputStream,
    "$new",
    fileInputStream
  ));

  let certificate: unknown;
  try {
    certificate = invoke(certificateFactory, "generateCertificate", bufferedInputStream);
  } finally {
    invoke(bufferedInputStream, "close");
  }

  const certificateInfo = Java.cast(
    certificate as Java.Wrapper,
    X509Certificate
  ) as unknown as JavaObject;
  options.logger.info("custom CA certificate loaded", {
    subject: readCertificateSubject(certificateInfo, options.logger)
  });

  const keyStoreType = invoke(KeyStore, "getDefaultType");
  const keyStore = asJavaObject(invoke(KeyStore, "getInstance", keyStoreType));
  invoke(keyStore, "load", null, null);
  invoke(keyStore, "setCertificateEntry", options.certificateAlias, certificate);

  const trustManagerAlgorithm = invoke(TrustManagerFactory, "getDefaultAlgorithm");
  const trustManagerFactory = asJavaObject(invoke(
    TrustManagerFactory,
    "getInstance",
    trustManagerAlgorithm
  ));
  invoke(trustManagerFactory, "init", keyStore);
  const trustManagers = invoke(trustManagerFactory, "getTrustManagers");

  const initDispatcher = SSLContext.init as JavaDispatcher | undefined;
  if (initDispatcher === undefined || typeof initDispatcher.overload !== "function") {
    throw new Error("javax.net.ssl.SSLContext.init overload selector is unavailable");
  }

  const initOverload = initDispatcher.overload(
    "[Ljavax.net.ssl.KeyManager;",
    "[Ljavax.net.ssl.TrustManager;",
    "java.security.SecureRandom"
  );

  const hook = installJavaMethodHook({
    className: "javax.net.ssl.SSLContext",
    methodName: "init",
    overload: [
      "[Ljavax.net.ssl.KeyManager;",
      "[Ljavax.net.ssl.TrustManager;",
      "java.security.SecureRandom"
    ],
    logger: options.logger,
    implementation(this: unknown, ...args: unknown[]) {
      const [keyManagers, , secureRandom] = args;
      options.logger.info("SSLContext.init using custom CA TrustManager", {
        certificatePath: options.certificatePath
      });
      return initOverload.call(this, keyManagers, trustManagers, secureRandom);
    }
  });

  if (hook !== null) {
    options.logger.info("Android certificate re-pinning ready", {
      certificatePath: options.certificatePath,
      certificateAlias: options.certificateAlias
    });
  }

  return hook;
}

function readCertificateSubject(certificate: JavaObject, logger: Logger): string | null {
  try {
    return String(invoke(certificate, "getSubjectX500Principal"));
  } catch (error) {
    logger.warn("custom CA loaded, but its subject could not be read", {
      error: serializeError(error)
    });
    return null;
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
