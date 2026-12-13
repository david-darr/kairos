"""Connections from this computer to a connector, for an account without machine access (connectors review, DNS
rebinding, 2026-12-02).

integrations.refuse_private_mcp checks an address when it is saved and before it is used, but a name can answer a
public address to that check and a private one a moment later. So every connection Kairos itself opens for such an
account goes through CheckedBackend: it resolves the name once, refuses if ANY answer is this computer or its
network, and connects to the address it checked. TLS still uses the name (httpcore2 passes the origin's host as the
server name), so certificates are checked as usual. Redirects (the MCP client follows them) open new connections and
are checked the same way.

Not covered here: a Claude chat's own connection to a remote server. Claude Code opens that itself from the address
Kairos hands it (core/integrations.list_mcp_servers_runtime re-checks the name just before).
"""
import asyncio
import socket
from typing import Optional

import httpcore2
from httpcore2._backends.auto import AutoBackend


class RefusedAddress(httpcore2.ConnectError):
    pass


def _private(address: str) -> bool:
    from core import integrations
    return integrations._private_address(address)


async def checked_addresses(host: str, port: int, resolver=None) -> list[str]:
    """The addresses `host` answers now, refused as a whole if any one is private."""
    if _private(host):
        raise RefusedAddress(f"{host} is on this computer or its network.")
    try:
        import ipaddress
        ipaddress.ip_address(host)
        return [host]   # a public address written out: nothing to resolve
    except ValueError:
        pass
    resolve = resolver or (lambda h, p: asyncio.get_running_loop().getaddrinfo(h, p, type=socket.SOCK_STREAM))
    infos = await resolve(host, port)
    found = [info[4][0] for info in infos]
    if not found:
        raise RefusedAddress(f"{host} did not resolve.")
    if any(_private(a) for a in found):
        raise RefusedAddress(f"{host} resolves to this computer or its network.")
    return found


class CheckedBackend(httpcore2.AsyncNetworkBackend):
    """Resolve once, check every answer, connect to a checked address."""

    def __init__(self, resolver=None, inner: Optional[httpcore2.AsyncNetworkBackend] = None):
        self._resolver, self._inner = resolver, inner or AutoBackend()

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        addresses = await checked_addresses(host, port, self._resolver)
        return await self._inner.connect_tcp(addresses[0], port, timeout=timeout, local_address=local_address,
                                             socket_options=socket_options)

    async def connect_unix_socket(self, path, timeout=None, socket_options=None):
        raise RefusedAddress("Not a network address.")

    async def sleep(self, seconds):
        await self._inner.sleep(seconds)


def guarded() -> bool:
    """Whether connections for the current account must go through CheckedBackend."""
    from core import accounts
    return not accounts.has_machine_access()


def client(resolver=None, **kwargs):
    """An httpx2.AsyncClient whose connections are checked when the current account lacks machine access."""
    import httpx2
    if not guarded() and resolver is None:
        return httpx2.AsyncClient(**kwargs)
    transport = httpx2.AsyncHTTPTransport()
    transport._pool._network_backend = CheckedBackend(resolver)
    return httpx2.AsyncClient(transport=transport, **kwargs)
