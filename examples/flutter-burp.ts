import { startFlutterBurp } from "../src/index.js";

export function installFlutterBurpExample(): void {
  startFlutterBurp({
    burpHost: "127.0.0.1",
    burpPort: 8080,
    targets: [
      { host: "example.com", port: 443 }
    ]
  });
}
