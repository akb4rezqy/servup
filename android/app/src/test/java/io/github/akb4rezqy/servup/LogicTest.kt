package io.github.akb4rezqy.servup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LogicTest {
    @Test
    fun panelAddress() {
        assertEquals("https://panel.example.com/", parsePanel(" panel.example.com ").toString())
        assertEquals("https://panel.example.com:8443/", parsePanel("https://panel.example.com:8443/login?x=1").toString())
        assertNull(parsePanel(""))
    }

    @Test
    fun plainHttpOnlyForLocalAddresses() {
        assertEquals("http://192.168.1.10:5011/", parsePanel("http://192.168.1.10:5011").toString())
        for (host in listOf("10.0.0.1", "127.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.0.255", "[fd12:3456::1]", "[::1]")) {
            assertEquals(host, "http://$host/", parsePanel("http://$host").toString())
        }
        for (host in listOf(
            "panel.example.com", "localhost", "192.168.1.10.example.com", "10.example.com", "8.8.8.8", "172.15.0.1", "172.32.0.1",
            "192.169.1.1", "11.0.0.1", "010.0.0.1", "10.0.0.256", "10.1", "10.0.0.1@example.com", "[2001:db8::1]", "[fc::1]",
        )) {
            assertNull(host, parsePanel("http://$host"))
        }
        // Without a scheme it stays https, also for a local address.
        assertEquals("https://192.168.1.10/", parsePanel("192.168.1.10").toString())
    }

    @Test
    fun formatting() {
        assertEquals("0 B", bytes(0.0))
        assertEquals("1.5 KiB", bytes(1536.0))
        assertEquals("—", bytes(null))
        assertEquals("5.0%", percent(5.0))
        assertEquals("42%", percent(42.4))
        assertEquals("0%", percent(0.0))
        assertEquals("2d 3h", uptime(2 * 86400.0 + 3 * 3600))
        assertEquals("my-app-2", slugify("  My App!! 2 "))
        assertEquals(1.0, niceCeiling(0.0), 0.0)
        assertEquals(0.5, niceCeiling(0.42), 1e-9)
        assertEquals(200.0, niceCeiling(120.0), 1e-9)
    }

    @Test
    fun rollbackSkipsTheRunningCommit() {
        fun deploy(id: String, commit: String?, status: String = "success") = DeployRecord(id, status = status, commitAfter = commit)
        val app = FleetApp("a", "a", deploys = listOf(deploy("4", "c", "failed"), deploy("3", "b"), deploy("2", "b"), deploy("1", "a")))
        assertEquals("a", app.rollbackCommit)
        assertNull(FleetApp("a", "a", deploys = listOf(deploy("1", "a"))).rollbackCommit)
    }

    @Test
    fun markdown() {
        val blocks = parseMarkdown("# Title\nHello\nworld\n\n- one\n  - two\n1. three\n```sh\ndf -h\n```\n| a | b |\n|---|---|\n| 1 | 2 |")
        assertEquals(Block.Heading("Title"), blocks[0])
        assertEquals(Block.Paragraph("Hello\nworld"), blocks[1])
        assertEquals(Block.Item("•", 1, "two"), blocks[3])
        assertEquals(Block.Item("1.", 0, "three"), blocks[4])
        assertEquals(Block.Code("df -h"), blocks[5])
        assertEquals(Block.Table(listOf(listOf("a", "b"), listOf("1", "2"))), blocks[6])
        // A reply that is still streaming has an open fence.
        assertEquals(listOf(Block.Code("ls")), parseMarkdown("```\nls"))
    }

    @Test
    fun wireFormat() {
        // A missing value must be sent as null, which tells the panel to keep the stored one.
        assertEquals("{\"key\":\"A\",\"value\":null}", json.encodeToString(EnvValue.serializer(), EnvValue("A", null)))
        assertTrue("id" !in json.encodeToString(ServerDraft.serializer(), ServerDraft("n", "h", 22, "u", "key", "")))
        val state = json.decodeFromString<CopilotState>("""{"messages":[{"id":"1","role":"assistant","text":"x","proposals":[],"segments":[{"type":"proposal","proposal":{"id":"p","command":"df","reason":"r","destructive":false,"commandClass":"readonly","state":"pending"}}],"at":"now"}],"connections":[],"active":null,"approvalMode":"always-ask"}""")
        assertEquals("df", state.messages[0].segments[0].proposal?.command)
    }
}
