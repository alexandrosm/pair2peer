# Ideas: what could be built on pair2peer

pair2peer connects devices and decides who gets in ([design](design.md)). Until the end of December 2026 these notes also planned what would run on top of that, for a household with a hub. That isn't part of
pair2peer any more. It's kept here because some of it took a while to find out, and because it says what the connection should be good enough for.

## The hub as the household's server

```
            ┌──────────────────────── hub (laptop / AI box) ────────────────────────┐
            │  signed content store: app manifests + content-addressed blobs        │
            │  publisher CLI (an agent publishes an app with one command)           │
            │  devices, data, logs                                                  │
            │  front doors sharing one API: WebRTC (ICE-lite peer), HTTP, HTTPS opt.│
            └───────────────▲───────────────────────────────────▲───────────────────┘
                            │ pair once (QR), then reconnect    │
      ┌─────────────────────┴──────┐                 ┌──────────┴─────────────────┐
      │ phone: frozen loader        │ ◄── relay ───► │ phone: same                 │
      │ sync engine + service worker│   (phones help │ apps keep working away from │
      │ serving /apps/<id>/ locally │   phones)      │ home, from the local cache  │
      └─────────────────────────────┘                └─────────────────────────────┘
```

- **Hub.** Holds signed app bundles (a manifest plus hashed blobs; the launcher is itself one of
  these apps), a publishing command for the laptop-side agent, the device list and data. It speaks
  WebRTC as an ICE-lite peer (Go and Pion are the likely implementation), so a browser can connect
  to it from QR data alone.
- **Phone.** A small, rarely changing *loader* page, installed once. After pairing it syncs signed
  bundles from the hub, and its service worker serves them locally, so apps keep working when the
  phone leaves the network.
- **Phones helping phones.** A paired phone can show the hub's invite or relay bundles to a new
  device, so the hub doesn't have to be in the room. Because bundles are signed, the path doesn't
  matter: a file from a USB stick, or one received over AirDrop or Quick Share, is as good as the
  hub.

## How an app reaches a phone: a ladder of fallbacks

The first QR code a new phone scans is a URL for the hub's setup page (`http://<hub>:8080/#invite`),
which picks the best rung for that phone:

| Rung | For | How | Internet |
|---|---|---|---|
| 1 | Android and iPhone | Installed web app: a frozen loader served once from an outside HTTPS host; WebRTC to the hub's ICE-lite peer | once |
| 2A | Android | The Chrome flag `unsafely-treat-insecure-origin-as-secure` for the hub's address; the hub serves the loader over HTTP. The setup page guides the user through it | none |
| 2B | iPhone | A userscript manager (Userscripts) bridging a Safari tab to the hub | once |
| 3 | either | A name-constrained private CA installed on the phone | none |
| 4 | any browser, guests | A plain HTTP session: works, but no camera, offline cache or install | none |

On every rung, a short approval code shown on the phone lets a person admit it: "Pixel 8 wants to
join. Enter the code it shows." Scanning the hub's code is a one-way visual channel, which on its own only proves
the phone reached the hub; entering that code is what lets the hub trust the phone (see
Seeing-Is-Believing in [prior art](prior-art.md#pairing-research)). Approving should mean typing
that code rather than tapping Allow: a bare Allow gets tapped by reflex
(see number matching in [prior art](prior-art.md#approving-devices)). The prompt runs on the hub's
screen if it has one, otherwise on an owner's phone. That is the *verified* model; a headless hub
can also admit phones with no prompt at all, from its printed code, under the *printed* model with
its own limits (see [Two security models](design.md#two-security-models)).

**The decisive open test** is rung 1 on an iPhone: a home-screen web app connecting to an ICE-lite
hub using only data from a QR code.

**Android without the internet.** A candidate rung: a small APK whose WebView serves the loader from
the APK's own files at `https://appassets.androidplatform.net` (Jetpack's WebViewAssetLoader), a
secure context with no internet at all. As Briar and F-Droid do with their apps, one phone could
pass it to the next over a hotspot. iPhones have no equivalent, so rung 1 stays the iPhone path.


## Old phones as smart-home devices

- A browser *device agent* page (Screen Wake Lock, and iOS Guided Access to keep it in front), or on
  Android, Termux with Termux:API for more access.
- Their parts used as phones use each other's today ([protocol 5.3](protocol.md#53-using-each-others-parts)), with
  permission given once, at home, instead of a tap each time.
- A local AI harness on the hub (for example Hermes Agent with a local model) orchestrates them.
- Battery safety: a hub-controlled smart plug keeps each phone between 20% and 80%.


## The hub as the household's internet

The longer-term hub is a local AI machine (an NVIDIA DGX Spark or two: 128 GB of unified memory
each, models up to about 200B parameters, or 405B across a linked pair) running an agent harness
such as Hermes Agent against a self-hosted model. Two ideas build on it:

- **Survivability.** Everything the household relies on (apps, data, the assistant itself) is served
  from the hub, so a long internet outage changes little.
- **LLM as web server.** The request is the prompt: the hub answers requests for pages from a local
  model plus local corpora, making limited clones of parts of the internet. Kiwix archives are the
  obvious starting corpus (English Wikipedia is about 111 GB with images, 43 GB without; Zimit builds
  archives of other sites).

pair2peer is the trust and transport layer underneath: how a phone first meets the hub, how it
knows it is talking to the real one, and how bundles and requests travel afterwards.

## Moving things

- **Signed bundles.** An app as a manifest with a version that only goes up, an expiry date and every file's hash, signed (TUF-lite, see [prior art](prior-art.md#signed-updates)). Then the way doesn't matter: from a hub, from
  another phone, or as a file. The demo sends files of any size, checked piece by piece ([protocol 5.7](protocol.md#57-files)).
- **Animated codes** for small things between devices that share no network. The demo shows its test report that way.
- **Store and forward** through a hub, for devices that aren't there at the same time.
