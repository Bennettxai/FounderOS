defmodule CanopyWeb.Plugs.RequireSharedSecret do
  @moduledoc """
  FounderOS patch (b), W13-23: Canopy answers only its one caller.

  Upstream's HTTP API and terminal socket had no authentication and relied
  on the loopback bind, so any local process (or a web page, through the
  socket) could open terminals, start agent runtimes and commit to
  worktrees. FounderOS reaches Canopy only through its own proxy, after its
  sign-in and local operator checks, and the proxy adds `x-canopy-secret`.

  Every HTTP request (installed in `CanopyWeb.Endpoint`, so the `:api`
  pipeline and the dev-only routes alike) and every `UserSocket` connection
  must carry `x-canopy-secret` equal to `CANOPY_SHARED_SECRET`, compared in
  constant time. A missing or wrong secret is a 401; with no secret
  configured, everything is refused (fail closed).

  `config :canopy, :require_shared_secret, false` switches the check off;
  only `config/test.exs` does, so upstream's own suite runs unchanged.

  Note for upstream: a shared secret is the smallest step that closes the
  open socket. A per-user token (the TODO in UserSocket) would replace it.
  """

  import Plug.Conn

  @header "x-canopy-secret"

  @spec header() :: String.t()
  def header, do: @header

  @spec init(keyword()) :: keyword()
  def init(opts), do: opts

  @spec call(Plug.Conn.t(), keyword()) :: Plug.Conn.t()
  def call(conn, _opts) do
    if allowed?(get_req_header(conn, @header) |> List.first()) do
      conn
    else
      conn
      |> put_resp_content_type("application/json")
      |> send_resp(401, ~s({"error":"unauthorized","message":"This Canopy only answers FounderOS."}))
      |> halt()
    end
  end

  @doc "Whether a presented secret lets the request through, under the current config."
  @spec allowed?(String.t() | nil) :: boolean()
  def allowed?(presented) do
    if required?(), do: valid?(presented, configured_secret()), else: true
  end

  @doc """
  Constant-time comparison of the presented secret with the configured one.
  Missing values, or no configured secret, are never valid.
  """
  @spec valid?(String.t() | nil, String.t() | nil) :: boolean()
  def valid?(presented, expected)
      when is_binary(presented) and is_binary(expected) and byte_size(expected) > 0 do
    Plug.Crypto.secure_compare(presented, expected)
  end

  def valid?(_presented, _expected), do: false

  @doc "The x-canopy-secret value from a socket's x_headers connect info."
  @spec from_x_headers(list() | nil) :: String.t() | nil
  def from_x_headers(headers) when is_list(headers) do
    Enum.find_value(headers, fn
      {name, value} when is_binary(name) -> if String.downcase(name) == @header, do: value
      _ -> nil
    end)
  end

  def from_x_headers(_), do: nil

  defp required?, do: Application.get_env(:canopy, :require_shared_secret, true) != false

  defp configured_secret, do: Application.get_env(:canopy, :shared_secret)
end
