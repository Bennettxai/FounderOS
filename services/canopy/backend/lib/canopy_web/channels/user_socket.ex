defmodule CanopyWeb.UserSocket do
  @moduledoc """
  Phoenix socket for user-facing real-time channels.

  Mounted at `/socket` (distinct from the `/live` LiveView socket).
  Routes terminal:session:* topics to SessionTerminalChannel.

  Auth: for Week-0 dev, the connect callback accepts all connections
  unconditionally and assigns a nil user_id.
  TODO(auth): validate a signed token from the `token` query param,
  decode it with Guardian, and assign the real user_id before
  allowing the connection.
  """

  use Phoenix.Socket

  channel "terminal:session:*", CanopyWeb.SessionTerminalChannel
  channel "live_runs:*", CanopyWeb.LiveRunsChannel

  @impl true
  def connect(_params, socket, connect_info) do
    # FounderOS patch (b), W13-23: the socket needs x-canopy-secret too
    # (CanopyWeb.Plugs.RequireSharedSecret). The loopback bind alone let any
    # local process, or a web page, open a terminal here.
    # TODO(auth): extract and verify params["token"] via Guardian.
    presented =
      connect_info
      |> Map.get(:x_headers)
      |> CanopyWeb.Plugs.RequireSharedSecret.from_x_headers()

    if CanopyWeb.Plugs.RequireSharedSecret.allowed?(presented) do
      {:ok, assign(socket, :user_id, nil)}
    else
      :error
    end
  end

  @impl true
  def id(_socket), do: nil
end
