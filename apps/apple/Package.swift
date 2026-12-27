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
    dependencies: [
        .package(url: "https://github.com/pointfreeco/swift-sharing", from: "2.0.0")
    ],
    targets: [
        .target(
            name: "CirqueCore",
            dependencies: [
                .product(name: "Sharing", package: "swift-sharing")
            ],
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
