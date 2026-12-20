/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

package com.i2vision.cli

import com.i2vision.cli.main
import com.i2vision.storage.I2VisionPaths
import com.i2vision.storage.impl.FileCacheStore
import kotlin.test.Test
import kotlin.test.assertTrue
import java.io.File
import java.nio.file.Files

/**
 * Functionality test for the discovery shell (`i2vision discover`).
 *
 * Verifies that running discovery via the CLI shell on a project produces
 * semantic cache artifacts (flows, components, business rules, summary).
 */
class DiscoveryShellCacheArtifactsTest {

    @Test
    fun `discovery shell provides semantic cache artifacts`() {
        val fixture = Files.createTempDirectory("discovery-shell-fixture").toFile()
        try {
            // settings.gradle.kts so the shell's project-root walk resolves to the fixture
            File(fixture, "settings.gradle.kts").writeText("")

            // A small source file so discovery has something to analyze
            val src = File(fixture, "src/main/kotlin/com/example/Foo.kt")
            src.parentFile.mkdirs()
            src.writeText("""
                package com.example

                class Calculator {
                    fun add(a: Int, b: Int): Int = a + b
                }
            """.trimIndent())

            // Run the discovery shell on the fixture project
            main(arrayOf("discover", fixture.absolutePath, "--intent=full_discovery"))

            val cacheDir = I2VisionPaths.getProjectCacheDir(fixture.absolutePath)
            val store = FileCacheStore(cacheDir)

            val yamlFiles = collectYamlFiles(cacheDir)
            assertTrue(
                yamlFiles.isNotEmpty(),
                "Expected semantic cache artifacts after discovery, found 0 yaml files in $cacheDir"
            )

            // Sanity: at least one real artifact layer (not just metadata) should be present
            val layers = listOf("structure", "flow", "logic", "code", "vision")
            val layerPresent = layers.any { layer ->
                File(cacheDir, layer).exists() ||
                        cacheDir.walkTopDown().any { it.isFile && it.path.contains("/$layer/") && it.extension == "yaml" }
            }
            assertTrue(
                layerPresent,
                "Expected artifacts under a known layer folder in $cacheDir"
            )
        } finally {
            fixture.deleteRecursively()
            // Clean up only this fixture's scoped project cache subdir (never the whole ~/.i2vision)
            I2VisionPaths.getProjectCacheDir(fixture.absolutePath).deleteRecursively()
        }
    }

    private fun collectYamlFiles(dir: File): List<File> =
        if (!dir.exists()) emptyList()
        else dir.walkTopDown()
            .filter { it.isFile && it.extension == "yaml" }
            .toList()
}
