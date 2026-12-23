# Third-party notices

This project uses the following third-party components. Each remains under its own license; the full
license texts are in the packages themselves (`node_modules/<package>/LICENSE` after `npm install`).

## Compiled into the contracts

| Component | Version | Use | License |
|---|---|---|---|
| `@lukso/lsp8-contracts` (with `@lukso/lsp1`, `lsp2`, `lsp4`, `lsp17` contracts and `@erc725/smart-contracts`) | 0.18.1 | LSP8 collection, ERC725Y data, ownership | Apache-2.0 |
| `@lukso/lsp4-contracts` | 0.17.3 | LSP4 constants | Apache-2.0 |
| `@openzeppelin/contracts` | 4.9.6 | Clones, Ownable, ECDSA, SignatureChecker (ERC-1271) | MIT |
| `@openzeppelin/contracts-upgradeable` | 4.9.6 | EIP-712 for clones | MIT |

## Relayer

| Component | Version | Use | License |
|---|---|---|---|
| `ethers` | 6.17.0 | RPC, signatures | MIT |
| `nodemailer` | 10.5.0 | E-mail through SMTP | MIT-0 |

## Development tools

| Component | Version | Use | License |
|---|---|---|---|
| `hardhat`, `@nomicfoundation/hardhat-toolbox` | 2.x, 5.x | Compilation, tests | MIT |
| `solc` | 0.8.28 | Solidity compiler (solc-js) | MIT |
| `@lukso/lsp0-contracts`, `@lukso/lsp6-contracts` (with `lsp14`, `lsp20`, `lsp25`) | 0.16.3 (lsp25 0.15.5) | A real Universal Profile and Key Manager in version 2's tests; not in the deployed contracts | Apache-2.0 |
| `ethers` | 6.x | Signing and encoding (tests, shared library) | MIT |

## App

| Component | Version | Use | License |
|---|---|---|---|
| `@capacitor/core`, `@capacitor/android`, `@capacitor/cli` | 8.5.2 | Android app shell | MIT |
| `@capacitor/app` | 8.1.3 | The Android back button | MIT |
| `@capacitor-mlkit/barcode-scanning` | 8.2.1 | Barcode scanning (Google ML Kit's code scanner) | Apache-2.0 |
| `ethers` | 6.17.0 | Signing, encoding, reading (bundled) | MIT |
| `esbuild` | 0.28.2 | Bundling | MIT |
| `androidx.biometric:biometric` | 1.1.0 | Fingerprint prompt | Apache-2.0 |
| `org.bouncycastle:bcprov-jdk18on` | 1.78.1 | secp256k1 and Keccak-256 | MIT (Bouncy Castle licence) |
| `qrcode-generator` | 1.4.4 | The setup code's QR in the admin page and the owner tools | MIT |
