// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Cirque",
    platforms: [
        .iOS(.v18),
        .macOS(.v15),
        .watchOS(.v11),
        .tvOS(.v18)
    ],
    products: [
        .library(
            name: "CirqueCore",
            targets: ["CirqueCore"]
        ),
        .library(
            name: "CirqueUI",
            targets: ["CirqueUI"]
        )
    ],
    targets: [
        .target(
            name: "CirqueCore",
            resources: [
                .process("Resources")
            ]
        ),
        .target(
            name: "CirqueUI",
            dependencies: ["CirqueCore"]
        ),
        .executableTarget(
            name: "CirqueApp",
            dependencies: ["CirqueCore", "CirqueUI"],
            exclude: ["Assets.xcassets"]
        ),
        .testTarget(
            name: "CirqueCoreTests",
            dependencies: ["CirqueCore"]
        ),
        .testTarget(
            name: "CirqueLayoutTests",
            dependencies: ["CirqueUI"]
        )
    ]
)
