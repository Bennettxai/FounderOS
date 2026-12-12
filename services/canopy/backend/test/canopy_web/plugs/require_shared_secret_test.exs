defmodule CanopyWeb.SharedSecretTestEnv do
  @moduledoc false
  # Switches the FounderOS shared secret on for one test and restores it.
  def require_secret(secret) do
    prev_required = Application.get_env(:canopy, :require_shared_secret)
    prev_secret = Application.get_env(:canopy, :shared_secret)
    Application.put_env(:canopy, :require_shared_secret, true)
    Application.put_env(:canopy, :shared_secret, secret)

    ExUnit.Callbacks.on_exit(fn ->
      restore(:require_shared_secret, prev_required)
      restore(:shared_secret, prev_secret)
    end)

    :ok
  end

  defp restore(key, nil), do: Application.delete_env(:canopy, key)
  defp restore(key, value), do: Application.put_env(:canopy, key, value)
end

defmodule CanopyWeb.Plugs.RequireSharedSecretTest do
  # FounderOS patch (b), W13-23. async: false because it changes app env.
  use CanopyWeb.ConnCase, async: false

  alias CanopyWeb.Plugs.RequireSharedSecret

  @secret "w13-test-secret-0123456789abcdef0123456789abcdef"

  setup do
    CanopyWeb.SharedSecretTestEnv.require_secret(@secret)
  end

  describe "HTTP" do
    test "401 without the secret", %{conn: conn} do
      conn = get(conn, "/api/v1/health")
      assert conn.status == 401
      assert conn.halted
      assert %{"error" => "unauthorized"} = Jason.decode!(conn.resp_body)
    end

    test "401 with a wrong secret", %{conn: conn} do
      conn = conn |> put_req_header("x-canopy-secret", "nope") |> get("/api/v1/health")
      assert conn.status == 401
    end

    test "401 with a secret that only shares a prefix", %{conn: conn} do
      conn =
        conn
        |> put_req_header("x-canopy-secret", binary_part(@secret, 0, 20))
        |> get("/api/v1/health")

      assert conn.status == 401
    end

    test "passes with the right secret", %{conn: conn} do
      conn = conn |> put_req_header("x-canopy-secret", @secret) |> get("/api/v1/health")
      assert conn.status == 200
    end

    test "covers routes outside the :api pipeline too", %{conn: conn} do
      assert get(conn, "/api/v1/openapi").status == 401
      assert post(conn, "/api/v1/runtimes/claude-local/credentials", %{}).status == 401
    end

    test "fails closed when no secret is configured", %{conn: conn} do
      Application.delete_env(:canopy, :shared_secret)
      assert get(conn, "/api/v1/health").status == 401

      conn = build_conn() |> put_req_header("x-canopy-secret", "") |> get("/api/v1/health")
      assert conn.status == 401
    end
  end

  describe "the comparison" do
    test "valid?/2 needs both values and a match" do
      assert RequireSharedSecret.valid?(@secret, @secret)
      refute RequireSharedSecret.valid?(nil, @secret)
      refute RequireSharedSecret.valid?(@secret, nil)
      refute RequireSharedSecret.valid?("", "")
      refute RequireSharedSecret.valid?(@secret <> "x", @secret)
    end

    test "uses Plug.Crypto.secure_compare, never ==, on the secret" do
      source = File.read!(Path.join([File.cwd!(), "lib/canopy_web/plugs/require_shared_secret.ex"]))
      assert source =~ "Plug.Crypto.secure_compare(presented, expected)"
      refute source =~ ~r/presented\s*==|==\s*expected/
    end

    test "is installed ahead of the router in the endpoint" do
      source = File.read!(Path.join([File.cwd!(), "lib/canopy_web/endpoint.ex"]))
      {secret_at, _} = :binary.match(source, "plug CanopyWeb.Plugs.RequireSharedSecret")
      {parsers_at, _} = :binary.match(source, "plug Plug.Parsers")
      {router_at, _} = :binary.match(source, "plug CanopyWeb.Router")
      assert secret_at < parsers_at and secret_at < router_at
    end
  end
end

defmodule CanopyWeb.UserSocketSharedSecretTest do
  # FounderOS patch (b), W13-23: the terminal socket refuses callers without
  # the secret. async: false because it changes app env.
  use ExUnit.Case, async: false
  import Phoenix.ChannelTest

  alias CanopyWeb.UserSocket

  @endpoint CanopyWeb.Endpoint
  @secret "w13-test-secret-0123456789abcdef0123456789abcdef"

  setup do
    CanopyWeb.SharedSecretTestEnv.require_secret(@secret)
  end

  describe "UserSocket.connect/3" do
    test "refused without the secret" do
      assert :error = connect(UserSocket, %{}, connect_info: %{x_headers: []})
      assert :error = connect(UserSocket, %{}, connect_info: %{})
    end

    test "refused with a wrong secret" do
      assert :error =
               connect(UserSocket, %{}, connect_info: %{x_headers: [{"x-canopy-secret", "nope"}]})
    end

    test "accepted with the right secret" do
      assert {:ok, _socket} =
               connect(UserSocket, %{}, connect_info: %{x_headers: [{"x-canopy-secret", @secret}]})
    end

    test "refused when no secret is configured" do
      Application.delete_env(:canopy, :shared_secret)

      assert :error =
               connect(UserSocket, %{}, connect_info: %{x_headers: [{"x-canopy-secret", @secret}]})
    end
  end

end
