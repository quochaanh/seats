import Link from "next/link";

export default function NotFound() {
  return (
    <section className="card">
      <h1>Not found</h1>
      <p>
        This page does not exist. If you opened a private signup link, check that you copied the whole
        link.
      </p>
      <p>
        <Link href="/">See upcoming events</Link>
      </p>
    </section>
  );
}
