#include "Luau/Allocator.h"
#include "Luau/Lexer.h"
#include "Luau/ParseResult.h"
#include "Luau/Parser.h"

#include <exception>
#include <cstring>
#include <string>

namespace
{
std::string diagnostics;
constexpr size_t MAX_SOURCE_BYTES = 2 * 1024 * 1024;

void appendDiagnostic(const Luau::ParseError& error)
{
    if (!diagnostics.empty())
        diagnostics += "\n";

    const Luau::Location& location = error.getLocation();
    diagnostics += "Line ";
    diagnostics += std::to_string(location.begin.line + 1);
    diagnostics += ", column ";
    diagnostics += std::to_string(location.begin.column + 1);
    diagnostics += ": ";
    diagnostics += error.getMessage();
}
} // namespace

// This bridge only parses source. It intentionally does not compile or execute
// user scripts, load Roblox services, or expose the Luau VM to the browser.
extern "C" const char* parse_luau(const char* source)
{
    diagnostics.clear();

    if (source == nullptr)
    {
        diagnostics = "Input source was null.";
        return diagnostics.c_str();
    }

    if (std::strlen(source) > MAX_SOURCE_BYTES)
    {
        diagnostics = "Input source exceeds the 2 MiB parser limit.";
        return diagnostics.c_str();
    }

    try
    {
        const std::string input(source);
        Luau::Allocator allocator;
        Luau::AstNameTable names(allocator);
        Luau::ParseOptions options;
        options.captureComments = false;

        Luau::ParseResult result =
            Luau::Parser::parse(input.data(), input.size(), names, allocator, options);

        for (const Luau::ParseError& error : result.errors)
            appendDiagnostic(error);
    }
    catch (const std::exception& error)
    {
        diagnostics = std::string("Luau parser error: ") + error.what();
    }
    catch (...)
    {
        diagnostics = "Luau parser failed with an unknown error.";
    }

    return diagnostics.empty() ? nullptr : diagnostics.c_str();
}
